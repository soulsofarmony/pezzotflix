package dev.pezzotflix.tv.player.net

import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSourceUtil
import androidx.media3.datasource.DataSpec
import java.io.IOException
import java.io.InterruptedIOException
import java.util.concurrent.ExecutorService
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/**
 * Loads the stream's two big resources over several TCP connections at once: the Direct Play file and the HLS media
 * segments ([isEligible]). Every other request (playlists, init segments) goes through one upstream source, as it is.
 *
 * Why (measured on the owner's TV on 2026-12-07, docs/journal/2026-12-07-tv-buffering-tcp.md): the two-hop Wi-Fi path
 * to the server loses about 1 % of the TCP segments. The link carries 100 Mb/s, but one connection collapses to
 * 17–27 Mb/s with seconds near zero, under the film's 16–28 Mb/s; two connections average 53 Mb/s, four to eight
 * 52–68 Mb/s with no second under 24.
 *
 * How:
 * - open() asks for the first [chunkBytes] on the caller's thread, so an HTTP error comes out of open() as it does
 *   from the upstream source, and takes the resource's size from that answer's Content-Range;
 * - the rest is cut in chunks of [chunkBytes], each loaded into memory by its own upstream source on a worker thread.
 *   At most [connections] chunks are buffered or loading at any time (about 12 MiB with the defaults);
 * - read() hands the bytes out in order, the loaded part of the first chunk included, and waits interruptibly;
 * - a chunk's error comes out of read() as the upstream threw it, after the bytes before it. Nothing is retried here:
 *   the load error policy decides, and Media3 opens again from where it got to;
 * - a first answer without a usable Content-Range (the server ignored the Range) falls back to the plain request;
 * - close() cancels the loads under way. Transfers are reported for the bytes handed to the reader.
 *
 * Like any DataSource, an instance serves one loading thread at a time, over many open/close cycles.
 */
@OptIn(UnstableApi::class)
class ParallelRangeDataSource private constructor(
    private val upstream: DataSource.Factory,
    private val executor: ExecutorService,
    private val buffers: BufferPool,
    private val chunkBytes: Int,
    private val connections: Int,
) : BaseDataSource(true) {

    /** The one upstream source of every pass-through open, made at the first of them. */
    private var plain: DataSource? = null

    /** The upstream source this open reads straight from (pass-through, fallback); null while chunks are loaded. */
    private var direct: DataSource? = null
    private var transfer: Transfer? = null
    private var opened = false
    private var firstUri: Uri? = null
    private var firstHeaders: Map<String, List<String>> = emptyMap()

    override fun open(dataSpec: DataSpec): Long {
        transferInitializing(dataSpec)
        val length = if (isEligible(dataSpec)) openChunked(dataSpec) else openPlain(dataSpec)
        opened = true
        transferStarted(dataSpec)
        return length
    }

    private fun openPlain(dataSpec: DataSpec): Long {
        val source = plain ?: upstream.createDataSource().also { plain = it }
        direct = source
        return source.open(dataSpec)
    }

    private fun openChunked(dataSpec: DataSpec): Long {
        val unbounded = dataSpec.length == C.LENGTH_UNSET.toLong()
        val firstLength = if (unbounded) chunkBytes.toLong() else minOf(chunkBytes.toLong(), dataSpec.length)
        val first = upstream.createDataSource()
        // Until a worker takes it over, close() closes it: after a failed open too.
        direct = first
        val firstOpen = first.open(dataSpec.subrange(0, firstLength))
        val headers = first.responseHeaders
        val range = contentRange(headers)
        if (range == null || range.start != dataSpec.position) {
            // No total to cut chunks from. The first request is the plain one when it covers the whole DataSpec.
            if (dataSpec.length == firstLength) return firstOpen
            first.close()
            return first.open(dataSpec)
        }
        val remaining = range.total - dataSpec.position
        val end = dataSpec.position + if (unbounded) remaining else minOf(remaining, dataSpec.length)
        val firstEnd = minOf(range.endExclusive, dataSpec.position + firstLength, end)
        firstUri = first.uri ?: dataSpec.uri
        firstHeaders = headers
        val t = Transfer(dataSpec, range.total, end)
        transfer = t
        t.begin(first, (firstEnd - dataSpec.position).toInt())
        direct = null
        t.fill()
        // What the upstream source answers to the plain request.
        return if (unbounded) remaining else dataSpec.length
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        val t = transfer
        val read = if (t != null) t.read(buffer, offset, length) else checkNotNull(direct) { "read before open" }.read(buffer, offset, length)
        if (read > 0) bytesTransferred(read)
        return read
    }

    override fun getUri(): Uri? = direct?.uri ?: firstUri

    override fun getResponseHeaders(): Map<String, List<String>> = direct?.responseHeaders ?: firstHeaders

    /** Safe after a failed open() and when called again. */
    override fun close() {
        val wasOpen = opened
        opened = false
        transfer?.close()
        transfer = null
        firstUri = null
        firstHeaders = emptyMap()
        val source = direct
        direct = null
        try {
            source?.close()
        } finally {
            if (wasOpen) transferEnded()
        }
    }

    /**
     * One open of a chunked resource: the window of chunks between the reader and the workers, all under [lock].
     * A worker left over from a closed transfer only ever touches its own transfer and chunk.
     */
    private inner class Transfer(private val spec: DataSpec, private val total: Long, private val end: Long) {
        private val lock = ReentrantLock()
        private val progress = lock.newCondition()
        private val window = ArrayDeque<Chunk>()

        /** The next byte for the reader. */
        private var position = spec.position

        /** Where the next chunk starts. */
        private var scheduled = spec.position

        /** A chunk failed, or the transfer is closed: no new chunk. */
        private var stopped = false
        private var closed = false

        /** The first chunk, already open on [source]: from here its worker owns the source. */
        fun begin(source: DataSource, length: Int) = lock.withLock { schedule(source, length, alreadyOpen = true) }

        /** Schedules chunks while the window has room. */
        fun fill() = lock.withLock {
            while (!stopped && window.size < connections && scheduled < end) {
                schedule(upstream.createDataSource(), minOf(chunkBytes.toLong(), end - scheduled).toInt(), alreadyOpen = false)
            }
        }

        private fun schedule(source: DataSource, length: Int, alreadyOpen: Boolean) {
            val chunk = Chunk(scheduled, length, buffers.obtain(), source, alreadyOpen)
            scheduled += length
            window.addLast(chunk)
            // submit, not execute: nothing a worker throws may reach the app's uncaught exception handler.
            executor.submit(Runnable { load(chunk) })
        }

        fun read(target: ByteArray, offset: Int, length: Int): Int = lock.withLock {
            var read = take(target, offset, length)
            while (read == 0) {
                try {
                    progress.await()
                } catch (_: InterruptedException) {
                    throw InterruptedIOException("Interrupted while waiting for a chunk")
                }
                read = take(target, offset, length)
            }
            read
        }

        /** The bytes copied, 0 when the first chunk has none yet, or the end; throws the error the reader reached. */
        private fun take(target: ByteArray, offset: Int, length: Int): Int {
            if (closed) throw InterruptedIOException("Closed while reading")
            if (position >= end) return C.RESULT_END_OF_INPUT
            val head = window.first()
            val consumed = (position - head.start).toInt()
            val available = head.filled - consumed
            if (available <= 0) {
                head.error?.let { throw it }
                return 0
            }
            val n = minOf(length, available)
            System.arraycopy(head.data, consumed, target, offset, n)
            position += n
            if (consumed + n == head.length) {
                window.removeFirst()
                release(head)
                fill()
            }
            return n
        }

        /** Runs on a worker thread, always to its end: it is what closes the chunk's source. */
        private fun load(chunk: Chunk) {
            lock.withLock { chunk.worker = Thread.currentThread() }
            try {
                if (!chunk.alreadyOpen && !chunk.canceled) {
                    chunk.source.open(spec.subrange(chunk.start - spec.position, chunk.length.toLong()))
                    checkSameResource(chunk)
                }
                var filled = 0
                while (filled < chunk.length && !chunk.canceled) {
                    val n = chunk.source.read(chunk.data, filled, chunk.length - filled)
                    if (n == C.RESULT_END_OF_INPUT) throw IOException("Chunk at ${chunk.start} ended after $filled of ${chunk.length} bytes")
                    filled += n
                    lock.withLock {
                        chunk.filled = filled
                        progress.signalAll()
                    }
                }
            } catch (e: Throwable) {
                // Anything, so that the reader never waits for a chunk that will not come.
                fail(chunk, e as? IOException ?: IOException("Unexpected failure loading a chunk", e))
            } finally {
                DataSourceUtil.closeQuietly(chunk.source)
                lock.withLock {
                    chunk.worker = null
                    chunk.finished = true
                    if (chunk.released) buffers.recycle(chunk.data)
                }
                // close() may have interrupted this thread after its last blocking call: not for the pool's next task.
                Thread.interrupted()
            }
        }

        /**
         * Every chunk must be a range of the resource the first answer described: another total, or an answer that
         * is no range any more (a 200: the file changed under an If-Range), would mix two files.
         */
        private fun checkSameResource(chunk: Chunk) {
            val range = contentRange(chunk.source.responseHeaders)
            if (range == null || range.total != total || range.start != chunk.start) {
                throw IOException("The resource changed while loading: chunk at ${chunk.start} of $total answered ${range?.start} of ${range?.total}")
            }
        }

        private fun fail(chunk: Chunk, error: IOException) = lock.withLock {
            // A canceled load fails because close() interrupted it: nobody reads it.
            if (!chunk.canceled) {
                chunk.error = error
                stopped = true
                progress.signalAll()
            }
        }

        /** The reader is done with [chunk]: its buffer goes back once the worker is done with it too. */
        private fun release(chunk: Chunk) {
            chunk.released = true
            if (chunk.finished) buffers.recycle(chunk.data)
        }

        fun close() = lock.withLock {
            closed = true
            stopped = true
            for (chunk in window) {
                chunk.canceled = true
                // Only while it loads this chunk (worker is set and cleared under the lock): OkHttp gives up at its next read.
                chunk.worker?.interrupt()
                release(chunk)
            }
            window.clear()
            progress.signalAll()
        }
    }

    /** One range of the resource and the buffer it is loaded into. Mutable state is guarded by the transfer's lock. */
    private class Chunk(val start: Long, val length: Int, val data: ByteArray, val source: DataSource, val alreadyOpen: Boolean) {
        /** Bytes of [data] loaded so far. */
        var filled = 0
        var error: IOException? = null

        /** The thread loading it, while it does. */
        var worker: Thread? = null

        /** The worker will not write to [data] any more. */
        var finished = false

        /** The reader will not read [data] any more. */
        var released = false

        @Volatile
        var canceled = false
    }

    /**
     * The chunk buffers, reused from chunk to chunk and shared by the sources of one factory: a steady load allocates
     * nothing, where a new 2 MiB array per chunk would keep the garbage collector of a 32-bit heap busy.
     */
    private class BufferPool(private val size: Int, private val max: Int) {
        private val free = ArrayDeque<ByteArray>()

        @Synchronized
        fun obtain(): ByteArray = free.removeLastOrNull() ?: ByteArray(size)

        @Synchronized
        fun recycle(buffer: ByteArray) {
            if (free.size < max) free.addLast(buffer)
        }
    }

    private class ContentRange(val start: Long, val endExclusive: Long, val total: Long)

    /**
     * [chunkBytes] and [connections] are parameters for the tests. The worker threads and the chunk buffers belong to
     * the factory, shared by its sources.
     */
    class Factory(
        private val upstream: DataSource.Factory,
        private val chunkBytes: Int = CHUNK_BYTES,
        private val connections: Int = CONNECTIONS,
    ) : DataSource.Factory {
        init {
            require(chunkBytes > 0 && connections > 0) { "chunkBytes and connections must be positive" }
        }

        private val threads = AtomicInteger()

        // No queue and no cap: a canceled load may sit in a socket read until the read timeout, and must not hold back
        // the chunks of the next open. In practice: [connections] threads, daemons, gone after IDLE_THREAD_S idle.
        private val executor: ExecutorService = ThreadPoolExecutor(0, Int.MAX_VALUE, IDLE_THREAD_S, TimeUnit.SECONDS, SynchronousQueue()) { task ->
            Thread(task, "pzf-range-${threads.incrementAndGet()}").apply { isDaemon = true }
        }
        private val buffers = BufferPool(chunkBytes, connections)

        override fun createDataSource(): ParallelRangeDataSource = ParallelRangeDataSource(upstream, executor, buffers, chunkBytes, connections)
    }

    companion object {
        /** Big enough for a connection to reach its speed, small enough for the window to fit the TV's heap. */
        const val CHUNK_BYTES = 2 * 1024 * 1024

        /** 2026-12-07: 4 to 8 connections gave 52–68 Mb/s; more only adds memory. OkHttp must keep as many idle (HttpClients). */
        const val CONNECTIONS = 6
        private const val IDLE_THREAD_S = 30L
        private val CONTENT_RANGE = Regex("""bytes (\d+)-(\d+)/(\d+)""")

        /**
         * The contract's getMediaFile (`…/s/{sessionToken}/file`) and the media segments of getHlsResource
         * (`…/hls/seg-N-NNNNN.m4s`): big, served from a file with Range. Never the rest: a subtitle can be an endless
         * streamed answer without a length, and must not get a Range the upstream source would not send.
         */
        internal fun isEligible(dataSpec: DataSpec): Boolean {
            val scheme = dataSpec.uri.scheme?.lowercase()
            if (scheme != "http" && scheme != "https") return false
            if (dataSpec.httpMethod != DataSpec.HTTP_METHOD_GET || dataSpec.isFlagSet(DataSpec.FLAG_ALLOW_GZIP)) return false
            val name = dataSpec.uri.lastPathSegment ?: return false
            return name == "file" || (name.startsWith("seg-") && name.endsWith(".m4s"))
        }

        /** `bytes first-last/total` of a partial answer; null without it or with an unknown total (`*`). */
        private fun contentRange(headers: Map<String, List<String>>): ContentRange? {
            val value = headers.entries.firstOrNull { it.key.equals("Content-Range", ignoreCase = true) }?.value?.firstOrNull() ?: return null
            val match = CONTENT_RANGE.matchEntire(value.trim()) ?: return null
            val first = match.groupValues[1].toLongOrNull() ?: return null
            val last = match.groupValues[2].toLongOrNull() ?: return null
            val total = match.groupValues[3].toLongOrNull() ?: return null
            return if (first <= last && last < total) ContentRange(first, last + 1, total) else null
        }
    }
}
