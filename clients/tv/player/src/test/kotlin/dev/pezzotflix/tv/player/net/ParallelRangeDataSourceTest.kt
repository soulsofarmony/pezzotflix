package dev.pezzotflix.tv.player.net

import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.TransferListener
import androidx.media3.datasource.okhttp.OkHttpDataSource
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import okhttp3.OkHttpClient
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InterruptedIOException
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.random.Random

/**
 * The data source over OkHttp against a real HTTP server (MockWebServer) that answers Range like the server's file
 * route, with chunks of a few bytes. The 60 s timeouts only turn a read that would wait forever into a failure.
 */
@OptIn(UnstableApi::class)
@RunWith(RobolectricTestRunner::class)
class ParallelRangeDataSourceTest {
    private data class Seen(val path: String, val range: String?)

    private val server = MockWebServer()
    private val client = OkHttpClient.Builder().readTimeout(5, TimeUnit.SECONDS).build()
    private val data = ByteArray(95) { (it * 7 + 3).toByte() }
    private val seen: MutableList<Seen> = Collections.synchronizedList(mutableListOf())

    @Before
    fun setUp() {
        server.start()
    }

    @After
    fun tearDown() {
        server.close()
        client.dispatcher.executorService.shutdown()
        client.connectionPool.evictAll()
    }

    private fun newSource(chunk: Int = 10, connections: Int = 4): ParallelRangeDataSource =
        ParallelRangeDataSource.Factory(OkHttpDataSource.Factory(client), chunk, connections).createDataSource()

    private fun uri(path: String): Uri = Uri.parse(server.url(path).toString())

    private fun spec(path: String, position: Long = 0, length: Long = UNSET): DataSpec = DataSpec(uri(path), position, length)

    private fun bytes(body: ByteArray, from: Int = 0, to: Int = body.size): Buffer = Buffer().write(body, from, to - from)

    /** Serves [body] on every path: 206 with Content-Range for a Range, else 200. [answer] may give another response. */
    private fun serve(body: ByteArray, answer: (start: Long, request: RecordedRequest) -> MockResponse? = { _, _ -> null }) {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val header = request.headers["Range"]
                seen += Seen(request.url.encodedPath, header)
                val range = header?.let { RANGE.matchEntire(it) }
                val start = range?.groupValues?.get(1)?.toLong() ?: 0L
                answer(start, request)?.let { return it }
                if (range == null) return MockResponse.Builder().body(bytes(body)).build()
                if (start >= body.size) return MockResponse.Builder().code(416).addHeader("Content-Range", "bytes */${body.size}").build()
                val last = minOf(range.groupValues[2].toLongOrNull() ?: Long.MAX_VALUE, body.size - 1L)
                return MockResponse.Builder()
                    .code(206)
                    .addHeader("Content-Range", "bytes $start-$last/${body.size}")
                    .body(bytes(body, start.toInt(), last.toInt() + 1))
                    .build()
            }
        }
    }

    /** Reads to the end, by default in small odd steps so that reads cross the chunks. */
    private fun readAll(source: DataSource, out: ByteArrayOutputStream = ByteArrayOutputStream(), step: Int = 7): ByteArray {
        val buffer = ByteArray(step)
        while (true) {
            val n = source.read(buffer, 0, buffer.size)
            if (n == C.RESULT_END_OF_INPUT) return out.toByteArray()
            out.write(buffer, 0, n)
        }
    }

    private fun readExactly(source: DataSource, count: Int): ByteArray {
        val out = ByteArray(count)
        var done = 0
        while (done < count) {
            val n = source.read(out, done, count - done)
            if (n == C.RESULT_END_OF_INPUT) return out.copyOf(done)
            done += n
        }
        return out
    }

    private fun until(what: String, cond: () -> Boolean) {
        val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
        while (!cond()) {
            check(System.nanoTime() < end) { "timed out waiting for $what" }
            Thread.sleep(5)
        }
    }

    /** Upstream sources that count their closes: a worker closes its chunk's source when the load ends. */
    private class Counting(private val upstream: DataSource.Factory) : DataSource.Factory {
        val created = AtomicInteger()
        val closed = AtomicInteger()

        override fun createDataSource(): DataSource {
            val real = upstream.createDataSource()
            created.incrementAndGet()
            return object : DataSource {
                override fun addTransferListener(transferListener: TransferListener) = real.addTransferListener(transferListener)

                override fun open(dataSpec: DataSpec): Long = real.open(dataSpec)

                override fun read(buffer: ByteArray, offset: Int, length: Int): Int = real.read(buffer, offset, length)

                override fun getUri(): Uri? = real.uri

                override fun getResponseHeaders(): Map<String, List<String>> = real.responseHeaders

                override fun close() {
                    real.close()
                    closed.incrementAndGet()
                }
            }
        }
    }

    private fun ranges(from: Int, to: Int, chunk: Int = 10): Set<String> = (from until to step chunk).map { "bytes=$it-${minOf(it + chunk, to) - 1}" }.toSet()

    @Test(timeout = 60_000)
    fun aBigResourceIsReadInOrderOverConcurrentRanges() {
        val inFlight = AtomicInteger()
        val most = AtomicInteger()
        val together = CountDownLatch(2)
        serve(data) { start, _ ->
            if (start == 0L) return@serve null
            most.accumulateAndGet(inFlight.incrementAndGet()) { a, b -> maxOf(a, b) }
            together.countDown()
            // Answered only once a second range request is waiting too: loading in sequence would time out here.
            val overlapped = together.await(10, TimeUnit.SECONDS)
            inFlight.decrementAndGet()
            if (overlapped) null else MockResponse.Builder().code(500).build()
        }
        val source = newSource(chunk = 10, connections = 4)
        assertEquals(95L, source.open(spec(FILE)))
        assertArrayEquals(data, readAll(source))
        source.close()

        assertEquals(Seen(FILE, "bytes=0-9"), seen.first())
        assertEquals(10, seen.size)
        assertEquals(ranges(0, 95), seen.map { it.range }.toSet())
        // At least two at once, and never more than the window.
        assertTrue("range requests in flight at once: ${most.get()}", most.get() in 2..4)
    }

    @Test(timeout = 60_000)
    fun aPositionAndALengthGiveWhatThePlainSourceGives() {
        serve(data)
        class Case(val position: Long, val length: Long, val requests: Set<String>)
        val cases = listOf(
            Case(7, UNSET, ranges(7, 95)),
            Case(7, 25, setOf("bytes=7-16", "bytes=17-26", "bytes=27-31")),
            Case(3, 4, setOf("bytes=3-6")),
            Case(20, 10, setOf("bytes=20-29")),
            // A length past the end: the bytes that are there, in the one request that finds the end.
            Case(90, 50, setOf("bytes=90-99")),
            Case(94, UNSET, setOf("bytes=94-103")),
            // At the very end the answer is a 416 without a total to cut chunks from: the plain request follows.
            Case(95, UNSET, setOf("bytes=95-104", "bytes=95-")),
        )
        val source = newSource(chunk = 10, connections = 4)
        val plain = OkHttpDataSource.Factory(client).createDataSource()
        for (c in cases) {
            val name = "position ${c.position} length ${c.length}"
            val expectedLength = plain.open(spec(FILE, c.position, c.length))
            val expected = readAll(plain)
            plain.close()
            seen.clear()

            assertEquals(name, expectedLength, source.open(spec(FILE, c.position, c.length)))
            assertArrayEquals(name, expected, readAll(source))
            source.close()
            assertEquals(name, c.requests, seen.map { it.range }.toSet())
            assertEquals(name, c.requests.size, seen.size)
        }
    }

    @Test(timeout = 60_000)
    fun otherResourcesAreOneUntouchedRequest() {
        val source = newSource(chunk = 10, connections = 4)
        // No Content-Length, like a subtitle that is still growing.
        serve(data) { _, _ -> MockResponse.Builder().chunkedBody(bytes(data), 16).build() }
        for (path in listOf(PLAYLIST, INIT, SUBTITLE, SHEET)) {
            seen.clear()
            assertEquals(path, UNSET, source.open(spec(path)))
            assertEquals(path, uri(path), source.uri)
            assertArrayEquals(path, data, readAll(source))
            source.close()
            assertEquals(listOf(Seen(path, null)), seen.toList())
        }
        // A position is the upstream source's own open-ended Range, not a chunk.
        serve(data)
        seen.clear()
        assertEquals(90L, source.open(spec(INIT, position = 5)))
        assertArrayEquals(data.copyOfRange(5, 95), readAll(source))
        source.close()
        assertEquals(listOf(Seen(INIT, "bytes=5-")), seen.toList())
    }

    @Test(timeout = 60_000)
    fun aServerThatIgnoresTheRangeStillGivesTheRightBytes() {
        serve(data) { _, _ -> MockResponse.Builder().body(bytes(data)).build() }
        val source = newSource(chunk = 10, connections = 4)

        assertEquals(95L, source.open(spec(FILE)))
        assertArrayEquals(data, readAll(source))
        source.close()
        // The first chunk's request, then the plain one.
        assertEquals(listOf("bytes=0-9", null), seen.map { it.range })

        seen.clear()
        assertEquals(83L, source.open(spec(FILE, position = 12)))
        assertArrayEquals(data.copyOfRange(12, 95), readAll(source))
        source.close()
        assertEquals(listOf("bytes=12-21", "bytes=12-"), seen.map { it.range })

        // A length within one chunk is the plain request already.
        seen.clear()
        assertEquals(6L, source.open(spec(FILE, position = 12, length = 6)))
        assertArrayEquals(data.copyOfRange(12, 18), readAll(source))
        source.close()
        assertEquals(listOf("bytes=12-17"), seen.map { it.range })
    }

    @Test(timeout = 60_000)
    fun aResourceThatFitsInOneChunkIsOneRequest() {
        val source = newSource(chunk = 10, connections = 4)
        for (size in listOf(1, 5, 10)) {
            val small = data.copyOf(size)
            serve(small)
            seen.clear()
            assertEquals(size.toLong(), source.open(spec(SEGMENT)))
            assertArrayEquals(small, readAll(source))
            source.close()
            assertEquals("size $size", listOf(Seen(SEGMENT, "bytes=0-9")), seen.toList())
        }
    }

    @Test(timeout = 60_000)
    fun anHttpErrorOfTheFirstRequestComesOutOfOpen() {
        val source = newSource(chunk = 10, connections = 4)
        serve(data) { _, _ -> MockResponse.Builder().code(403).build() }
        val forbidden = assertThrows(HttpDataSource.InvalidResponseCodeException::class.java) { source.open(spec(FILE)) }
        assertEquals(403, forbidden.responseCode)
        source.close()
        source.close()
        assertEquals(1, seen.size)

        // The headers the load error policy reads are there.
        serve(data) { _, _ -> MockResponse.Builder().code(503).addHeader("Retry-After", "1").build() }
        val preparing = assertThrows(HttpDataSource.InvalidResponseCodeException::class.java) { source.open(spec(SEGMENT)) }
        assertEquals(503, preparing.responseCode)
        assertEquals(listOf("1"), preparing.headerFields["Retry-After"])
        source.close()

        // And the source is as good as new.
        serve(data)
        assertEquals(95L, source.open(spec(SEGMENT)))
        assertArrayEquals(data, readAll(source))
        source.close()
    }

    @Test(timeout = 60_000)
    fun anHttpErrorOfALaterChunkComesOutOfReadAfterTheBytesBeforeIt() {
        serve(data) { start, _ -> if (start == 20L) MockResponse.Builder().code(500).build() else null }
        val source = newSource(chunk = 10, connections = 4)
        source.open(spec(FILE))
        val out = ByteArrayOutputStream()
        val error = assertThrows(HttpDataSource.InvalidResponseCodeException::class.java) { readAll(source, out) }
        assertEquals(500, error.responseCode)
        assertEquals(uri(FILE), error.dataSpec.uri)
        assertArrayEquals(data.copyOf(20), out.toByteArray())
        // Asked again, the same error and not a wait.
        assertThrows(HttpDataSource.InvalidResponseCodeException::class.java) { source.read(ByteArray(1), 0, 1) }
        source.close()
    }

    @Test(timeout = 60_000)
    fun aResourceThatChangesBetweenChunksIsAnError() {
        val changed = mapOf(
            "another size" to MockResponse.Builder().code(206).addHeader("Content-Range", "bytes 20-29/400").body(bytes(ByteArray(10))).build(),
            "no range any more" to MockResponse.Builder().body(bytes(ByteArray(400))).build(),
        )
        val source = newSource(chunk = 10, connections = 4)
        for ((name, response) in changed) {
            serve(data) { start, _ -> if (start == 20L) response else null }
            source.open(spec(FILE))
            val out = ByteArrayOutputStream()
            val error = assertThrows(name, IOException::class.java) { readAll(source, out) }
            assertTrue("$name: $error", error.message.orEmpty().startsWith("The resource changed"))
            assertArrayEquals(name, data.copyOf(20), out.toByteArray())
            source.close()
        }
    }

    @Test(timeout = 60_000)
    fun closeStopsTheLoadsAndTheSameSourceOpensAgain() {
        val big = ByteArray(200) { (it * 5 + 1).toByte() }
        val waiting = CountDownLatch(2)
        val hold = CountDownLatch(1)
        serve(big) { start, request ->
            if (request.url.encodedPath == FILE && start != 0L) {
                waiting.countDown()
                hold.await(10, TimeUnit.SECONDS)
            }
            null
        }
        val source = newSource(chunk = 10, connections = 3)
        source.open(spec(FILE))
        // The window is full: the first chunk and two more requests, held by the server.
        assertTrue(waiting.await(10, TimeUnit.SECONDS))
        assertArrayEquals(big.copyOf(4), readExactly(source, 4))
        source.close()
        source.close()
        hold.countDown()

        assertEquals(200L, source.open(spec(SEGMENT)))
        assertArrayEquals(big, readAll(source))
        source.close()
        assertEquals(20, seen.count { it.path == SEGMENT })
        // Nothing more was asked of the closed transfer.
        assertEquals(ranges(0, 30), seen.filter { it.path == FILE }.map { it.range }.toSet())
        assertEquals(3, seen.count { it.path == FILE })
    }

    @Test(timeout = 60_000)
    fun closeCancelsTheLoadsUnderWay() {
        val waiting = CountDownLatch(2)
        val hold = CountDownLatch(1)
        serve(data) { start, _ ->
            if (start != 0L) {
                waiting.countDown()
                hold.await(30, TimeUnit.SECONDS)
            }
            null
        }
        // No read timeout, and a server that does not answer: only the cancellation ends these loads.
        val upstream = Counting(OkHttpDataSource.Factory(client.newBuilder().readTimeout(0, TimeUnit.SECONDS).build()))
        val source = ParallelRangeDataSource.Factory(upstream, 10, 3).createDataSource()
        source.open(spec(FILE))
        assertTrue(waiting.await(10, TimeUnit.SECONDS))
        assertEquals(3, upstream.created.get())
        source.close()
        until("the loads to end") { upstream.closed.get() == 3 }
        hold.countDown()
    }

    @Test(timeout = 60_000)
    fun aReadWaitingForBytesIsInterruptible() {
        serve(data) { start, _ ->
            if (start != 0L) return@serve null
            // The headers at once, the body never: open() returns and the first chunk stays empty.
            MockResponse.Builder().code(206).addHeader("Content-Range", "bytes 0-9/95").body(bytes(data, 0, 10)).bodyDelay(60, TimeUnit.SECONDS).build()
        }
        val source = newSource(chunk = 10, connections = 4)
        assertEquals(95L, source.open(spec(FILE)))
        val thrown = AtomicReference<Throwable>()
        val reader = Thread {
            try {
                source.read(ByteArray(8), 0, 8)
            } catch (e: Throwable) {
                thrown.set(e)
            }
        }
        reader.start()
        until("the read to wait") { reader.state == Thread.State.WAITING }
        reader.interrupt()
        reader.join(10_000)
        assertFalse(reader.isAlive)
        assertTrue("thrown: ${thrown.get()}", thrown.get() is InterruptedIOException)
        source.close()
    }

    @Test(timeout = 60_000)
    fun transfersAreReportedForTheBytesHandedToTheReader() {
        serve(data)
        val events = mutableListOf<String>()
        var bytes = 0
        val source = newSource(chunk = 10, connections = 4)
        source.addTransferListener(
            object : TransferListener {
                override fun onTransferInitializing(source: DataSource, dataSpec: DataSpec, isNetwork: Boolean) {
                    events += "initializing network=$isNetwork"
                }

                override fun onTransferStart(source: DataSource, dataSpec: DataSpec, isNetwork: Boolean) {
                    events += "start"
                }

                override fun onBytesTransferred(source: DataSource, dataSpec: DataSpec, isNetwork: Boolean, bytesTransferred: Int) {
                    bytes += bytesTransferred
                }

                override fun onTransferEnd(source: DataSource, dataSpec: DataSpec, isNetwork: Boolean) {
                    events += "end"
                }
            },
        )
        for (path in listOf(FILE, PLAYLIST)) {
            events.clear()
            bytes = 0
            source.open(spec(path))
            readAll(source)
            source.close()
            source.close()
            assertEquals(path, listOf("initializing network=true", "start", "end"), events)
            assertEquals(path, 95, bytes)
        }
    }

    @Test(timeout = 60_000)
    fun theUriAndTheHeadersAreThoseOfTheFirstAnswer() {
        serve(data)
        val source = newSource(chunk = 10, connections = 4)
        assertNull(source.uri)
        source.open(spec(FILE))
        assertEquals(uri(FILE), source.uri)
        assertEquals(listOf("bytes 0-9/95"), source.responseHeaders["Content-Range"])
        readAll(source)
        assertEquals(listOf("bytes 0-9/95"), source.responseHeaders["Content-Range"])
        source.close()
        assertNull(source.uri)
        assertTrue(source.responseHeaders.isEmpty())
    }

    /** Buffers go from chunk to chunk and loads are cut at every close: the bytes must still be the file's. */
    @Test(timeout = 60_000)
    fun manyOpensCutShortKeepTheBytesRight() {
        val big = Random(7).nextBytes(300_000)
        serve(big)
        val upstream = Counting(OkHttpDataSource.Factory(client))
        val source = ParallelRangeDataSource.Factory(upstream, 4096, 6).createDataSource()
        val random = Random(11)
        repeat(30) {
            val position = random.nextInt(big.size - 1)
            source.open(spec(FILE, position.toLong()))
            val got = readExactly(source, random.nextInt(1, 40_000))
            assertArrayEquals("at $position", big.copyOfRange(position, position + got.size), got)
            source.close()
        }
        assertEquals(big.size.toLong(), source.open(spec(FILE)))
        assertArrayEquals(big, readAll(source))
        source.close()
        // Every upstream source was closed by its worker, the ones cut before they started too.
        until("every upstream source to close") { upstream.closed.get() == upstream.created.get() }
    }

    /** The sizes the player runs with (2 MiB chunks, 6 connections) on a resource the size of an HLS segment. */
    @Test(timeout = 60_000)
    fun theDefaultsLoadASegmentInEightRequests() {
        val segment = Random(3).nextBytes(15 * 1024 * 1024 + 123)
        serve(segment)
        val source = ParallelRangeDataSource.Factory(OkHttpDataSource.Factory(client)).createDataSource()
        assertEquals(segment.size.toLong(), source.open(spec(SEGMENT)))
        assertArrayEquals(segment, readAll(source, step = 64 * 1024))
        source.close()
        assertEquals(Seen(SEGMENT, "bytes=0-2097151"), seen.first())
        assertEquals(ranges(0, segment.size, ParallelRangeDataSource.CHUNK_BYTES), seen.map { it.range }.toSet())
        assertEquals(8, seen.size)
    }

    @Test
    fun onlyTheFileAndTheMediaSegmentsAreLoadedInChunks() {
        val cases = listOf(
            "http://tv.test/video/media/s/tok/file" to true,
            "https://tv.test/video/media/s/tok/file" to true,
            "http://tv.test:8080/video/media/s/tok/file?x=1" to true,
            "http://tv.test/video/media/s/tok/hls/seg-0-00012.m4s" to true,
            "http://tv.test/video/media/s/tok/hls/seg-1-00000.m4s" to true,
            "http://tv.test/video/media/s/tok/hls/main.m3u8" to false,
            "http://tv.test/video/media/s/tok/hls/media-0.m3u8" to false,
            "http://tv.test/video/media/s/tok/hls/init-0.mp4" to false,
            "http://tv.test/video/media/s/tok/subtitles/s5.vtt" to false,
            "http://tv.test/video/media/s/tok/subtitles/s7.sup" to false,
            "http://tv.test/video/media/s/tok/trickplay/sheet-0.jpg" to false,
            "http://tv.test/video/media/images/abc" to false,
            "http://tv.test/video/media/s/tok/file/other" to false,
            "http://tv.test/" to false,
            "file:///sdcard/file" to false,
            "content://media/file" to false,
        )
        for ((url, expected) in cases) {
            assertEquals(url, expected, ParallelRangeDataSource.isEligible(DataSpec(Uri.parse(url))))
        }
        val file = Uri.parse("http://tv.test/video/media/s/tok/file")
        assertFalse(ParallelRangeDataSource.isEligible(DataSpec.Builder().setUri(file).setHttpMethod(DataSpec.HTTP_METHOD_HEAD).build()))
        assertFalse(ParallelRangeDataSource.isEligible(DataSpec.Builder().setUri(file).setFlags(DataSpec.FLAG_ALLOW_GZIP).build()))
    }

    private companion object {
        const val UNSET = -1L
        const val FILE = "/video/media/s/tok/file"
        const val SEGMENT = "/video/media/s/tok/hls/seg-0-00012.m4s"
        const val PLAYLIST = "/video/media/s/tok/hls/media-0.m3u8"
        const val INIT = "/video/media/s/tok/hls/init-0.mp4"
        const val SUBTITLE = "/video/media/s/tok/subtitles/s1.vtt"
        const val SHEET = "/video/media/s/tok/trickplay/sheet-0.jpg"
        val RANGE = Regex("""bytes=(\d+)-(\d*)""")
    }
}
