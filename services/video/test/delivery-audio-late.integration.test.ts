// An audio track that starts late (The Lighthouse, 2026-12-07): the Italian dub has no packet before 10.1 s.
// Copied, it keeps ffmpeg's mp4 muxer (delay_moov) from writing anything until then: the first fragment of a
// run started before 10.1 s holds every GOP up to there, across the segment boundaries in between. The start
// of that run fails as audio_starts_late, a format failure that excludes the copy; the converted track is
// padded with silence from the run's start (first_pts) and plays. A run started after the audio begins copies
// it as usual. Also: a track so late that ffmpeg cannot size the first moof (over 32 KiB), and a healthy file
// with GOPs shorter than its audio blocks, whose restarts must not be blamed on the audio.
// The fixtures are generated; skipped without ffmpeg.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { execa } from 'execa';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseInit } from '../src/modules/delivery/bmff.ts';
import type { MediaFacts } from '../src/shared/media-facts.ts';
import type { AudioAction, DirectStreamPlan, TranscodePlan } from '../src/shared/playback-plan.ts';
import type { StreamHandle, StreamStartResult } from '../src/shared/ports.ts';
import { harness, type Harness } from './helpers/delivery-harness.ts';
import { directStreamPlan, factsOf, ffmpeg, FFPROBE, samplesOf, skipNotice, tempDir, transcodePlan } from './helpers/delivery-media.ts';

const skip = skipNotice('delivery-audio-late', false);

/** Where the audio track starts. */
const AUDIO_FROM_MS = 10_100;
/** How far a segment's audio may start or end from its video: frames, not seconds. */
const ALIGN_MS = 300;
const COPY: AudioAction = { kind: 'copy' };
const FLAC: AudioAction = { kind: 'convert', codec: 'flac', channels: 2, bitrateBps: null, layout: null };
const LATE = {
  kind: 'audio_starts_late',
  class: 'format',
  suspect: 'audio',
  terminal: true,
  exclusion: { dimension: 'audio', action: 'copy', codec: 'ac3', cause: 'server', error: 'audio_starts_late' },
};

describe.skipIf(skip !== null)('delivery: an audio track that starts late', () => {
  let root: string;
  let h: Harness;
  let facts: MediaFacts;
  /** 50 fps, AC-3 from 70 s: 3500 video samples before the audio, a first moof ffmpeg cannot size. */
  let veryLate: MediaFacts;
  /** GOPs of 280 ms, FLAC from 0 in blocks of 256 ms: nothing is late. */
  let shortGop: MediaFacts;

  beforeAll(async () => {
    root = tempDir('pzf-audio-late-');
    // 30 s of H.264 with a keyframe every second (as the real file); AC-3 stereo from 10.1 s to the end.
    await ffmpeg([
      '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25',
      '-itsoffset', String(AUDIO_FROM_MS / 1000), '-f', 'lavfi', '-i', 'sine=f=440:sample_rate=48000',
      '-t', '30',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '2', '-g', '25', '-keyint_min', '25', '-sc_threshold', '0',
      '-c:a', 'ac3', '-b:a', '192k', '-ac', '2',
      join(root, 'late.mkv'),
    ]);
    await ffmpeg([
      '-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=50',
      '-itsoffset', '70', '-f', 'lavfi', '-i', 'sine=f=440:sample_rate=48000',
      '-t', '80',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '2', '-g', '50', '-keyint_min', '50', '-sc_threshold', '0',
      '-c:a', 'ac3', '-b:a', '192k', '-ac', '2',
      join(root, 'very-late.mkv'),
    ]);
    await ffmpeg([
      '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25',
      '-f', 'lavfi', '-i', 'sine=f=440:sample_rate=48000',
      '-t', '30',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '2', '-g', '7', '-keyint_min', '7', '-sc_threshold', '0',
      '-c:a', 'flac', '-frame_size', '12288', '-ac', '2',
      join(root, 'short-gop.mkv'),
    ]);
    facts = await factsOf(join(root, 'late.mkv'), { rootName: 'Gen', relPath: 'late.mkv' });
    veryLate = await factsOf(join(root, 'very-late.mkv'), { rootName: 'Gen', relPath: 'very-late.mkv' });
    shortGop = await factsOf(join(root, 'short-gop.mkv'), { rootName: 'Gen', relPath: 'short-gop.mkv' });
    h = await harness([{ name: 'Gen', path: root }]);
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    if (root) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });

  const get = (url: string) => h.app.inject({ method: 'GET', url });
  const base = (handle: StreamHandle) => handle.locators.stream.replace(/main\.m3u8$/, '');
  const segUrl = (handle: StreamHandle, j: number) => `${base(handle)}seg-0-${String(j).padStart(5, '0')}.m4s`;

  /** The start's answer once the keyframe index is there. */
  async function tryStart(plan: DirectStreamPlan | TranscodePlan, id: string): Promise<StreamStartResult> {
    for (let i = 0; i < 120; i++) {
      const r = await h.delivery.port.start(plan, `s-${id}`);
      if (r.ok || r.code !== 'STREAM_PREPARING') return r;
      await new Promise((res) => setTimeout(res, 250));
    }
    throw new Error('still preparing');
  }

  async function start(plan: DirectStreamPlan | TranscodePlan, id: string): Promise<StreamHandle> {
    const r = await tryStart(plan, id);
    if (!r.ok) throw new Error(`start failed: ${JSON.stringify(r)}`);
    return r.handle;
  }

  /** The segment starts of the stream's playlist (ms), from its EXTINF durations. */
  async function startsOf(handle: StreamHandle): Promise<number[]> {
    const media = (await get(`${base(handle)}media-0.m3u8`)).body;
    const durations = [...media.matchAll(/#EXTINF:([\d.]+)/g)].map((m) => Number(m[1]) * 1000);
    const starts: number[] = [];
    let t = 0;
    for (const d of durations) {
      starts.push(t);
      t += d;
    }
    return starts;
  }

  /**
   * The start itself fails, with the record that re-plans it: the Session Manager never hands the client a
   * stream that cannot play. Returns where the failure was placed (ms).
   */
  async function expectLate(plan: DirectStreamPlan | TranscodePlan, id: string): Promise<number> {
    const r = await tryStart(plan, id);
    expect(r).toMatchObject({ ok: false, code: 'STREAM_FAILED', failure: LATE });
    if (r.ok || r.code !== 'STREAM_FAILED') throw new Error('unreachable');
    return r.failure.positionMs!;
  }

  /**
   * Every segment from the one at fromMs to the end is served, its audio within ALIGN_MS of its video at both
   * ends. Returns the PTS of the first audio sample served.
   */
  async function expectServed(handle: StreamHandle, fromMs: number, label: string, opts: { minSegments?: number; retried?: boolean } = {}): Promise<number> {
    const starts = await startsOf(handle);
    const first = starts.findLastIndex((s) => s <= fromMs);
    const init = parseInit((await get(`${base(handle)}init-0.mp4`)).rawPayload);
    const video = init.tracks.find((t) => t.handler === 'vide')!.id;
    const audio = init.tracks.find((t) => t.handler === 'soun')!.id;
    const lines: string[] = [];
    let bad = 0;
    let firstAudio = Number.NaN;
    for (let j = first; j < starts.length; j++) {
      const r = await get(segUrl(handle, j));
      if (r.statusCode !== 200) {
        const status = await h.delivery.port.status({ streamId: handle.streamId });
        throw new Error(`${label}: segment ${j} → ${r.statusCode} ${r.body.slice(0, 300)} ${JSON.stringify(status)}\n${lines.join('\n')}`);
      }
      const ss = samplesOf(r.rawPayload, init);
      const v = ss.filter((s) => s.track === video);
      const a = ss.filter((s) => s.track === audio);
      const vStart = Math.min(...v.map((s) => s.pts));
      const vEnd = Math.max(...v.map((s) => s.pts + s.duration));
      const aStart = a.length ? a[0]!.pts : Number.NaN;
      const aEnd = a.length ? a.at(-1)!.pts + a.at(-1)!.duration : Number.NaN;
      if (j === first) firstAudio = aStart;
      // The video starts on the segment's boundary: the grid is the one the playlist announces.
      const ok = a.length > 0 && Math.abs(vStart - starts[j]!) <= 1 && Math.abs(aStart - vStart) <= ALIGN_MS && Math.abs(aEnd - vEnd) <= ALIGN_MS;
      if (!ok) bad++;
      lines.push(`  seg ${j} (${starts[j]!.toFixed(0)}): video ${vStart.toFixed(0)}..${vEnd.toFixed(0)}, audio ${a.length ? `${aStart.toFixed(0)}..${aEnd.toFixed(0)}` : 'none'}${ok ? '' : '  <-- wrong'}`);
    }
    expect(starts.length - first, `${label}: segments`).toBeGreaterThanOrEqual(opts.minSegments ?? 4);
    expect(bad, `${label}: segments off the grid or without aligned audio\n${lines.join('\n')}`).toBe(0);
    const status = (await h.delivery.port.status({ streamId: handle.streamId }))!;
    expect(status.state, label).toBe('active');
    // A restart may have needed delivery's own retry (one keyframe earlier); nothing else may have failed.
    if (opts.retried) expect(status.failure?.kind ?? 'restart_mismatch', label).toBe('restart_mismatch');
    else expect(status.failure, label).toBeNull();
    await h.delivery.port.stop({ streamId: handle.streamId }, 'stopped');
    return firstAudio;
  }

  it('the fixture: video from 0, the audio track from 10.1 s', async () => {
    const { stdout } = await execa(FFPROBE, ['-v', 'error', '-show_entries', 'packet=stream_index,pts_time', '-of', 'json', join(root, 'late.mkv')]);
    const packets = (JSON.parse(stdout) as { packets: { stream_index: number; pts_time: string }[] }).packets;
    const firstMs = (stream: number) => Math.min(...packets.filter((p) => p.stream_index === stream).map((p) => Number(p.pts_time) * 1000));
    expect(firstMs(0)).toBeLessThan(100);
    expect(firstMs(1)).toBeGreaterThanOrEqual(AUDIO_FROM_MS - 50);
    expect(firstMs(1)).toBeLessThan(AUDIO_FROM_MS + 50);
    expect(facts.durationMs).toBeGreaterThan(29_000);
  });

  it('Direct Stream, AC-3 copied, from the start: the start fails as audio_starts_late, a format failure that excludes the copy', async () => {
    const at = await expectLate(directStreamPlan('copy0', facts, { audioIndex: 1, action: COPY }), 'copy0');
    // The boundary the fragment swallowed: after the start of the file, before the audio.
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(AUDIO_FROM_MS);
  }, 60_000);

  it('Direct Stream, AC-3 copied, started inside the silent part: the same failure', async () => {
    const at = await expectLate(directStreamPlan('copy6', facts, { audioIndex: 1, action: COPY, startPositionMs: 6000 }), 'copy6');
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(AUDIO_FROM_MS);
  }, 60_000);

  it('Direct Stream, AC-3 copied, started after the audio begins: served as usual', async () => {
    await expectServed(await start(directStreamPlan('copy15', facts, { audioIndex: 1, action: COPY, startPositionMs: 15_000 }), 'copy15'), 15_000, 'DS copy from 15 s');
  }, 60_000);

  it('Direct Stream, AC-3 → FLAC, from the start: every segment is cut on the grid, with silence until the track begins', async () => {
    const firstAudio = await expectServed(await start(directStreamPlan('flac0', facts, { audioIndex: 1, action: FLAC }), 'flac0'), 0, 'DS flac from 0');
    expect(Math.abs(firstAudio)).toBeLessThanOrEqual(ALIGN_MS);
  }, 60_000);

  it('Direct Stream, AC-3 → FLAC, started inside the silent part', async () => {
    await expectServed(await start(directStreamPlan('flac6', facts, { audioIndex: 1, action: FLAC, startPositionMs: 6000 }), 'flac6'), 6000, 'DS flac from 6 s');
  }, 60_000);

  it('software Transcode: the copied track fails the same way (the audio is excluded, not the video); converted, or copied from after its start, it plays', async () => {
    await expectLate(transcodePlan('txcopy', facts, { audioIndex: 1, action: COPY }), 'txcopy');
    await expectServed(await start(transcodePlan('txaac', facts, { audioIndex: 1 }), 'txaac'), 0, 'Transcode AAC from 0');
    await expectServed(await start(transcodePlan('txcopy16', facts, { audioIndex: 1, action: COPY, startPositionMs: 16_000 }), 'txcopy16'), 16_000, 'Transcode copy from 16 s', { minSegments: 3 });
  }, 180_000);

  it('a track 70 s late, 3500 video samples before it: the first moof has no size, and it is the same failure; converted, it plays', async () => {
    // Placed at the start of the run: the fragment could not be read.
    expect(await expectLate(directStreamPlan('vl-copy', veryLate, { audioIndex: 1, action: COPY }), 'vl-copy')).toBe(0);
    await expectServed(await start(directStreamPlan('vl-flac', veryLate, { audioIndex: 1, action: FLAC }), 'vl-flac'), 0, 'DS flac from 0, audio from 70 s');
    await expectServed(await start(directStreamPlan('vl-flac40', veryLate, { audioIndex: 1, action: FLAC, startPositionMs: 40_000 }), 'vl-flac40'), 40_000, 'DS flac from 40 s, audio from 70 s');
  }, 180_000);

  it('GOPs shorter than the audio blocks, audio from 0: a restart is never blamed on the audio, the copy is served', async () => {
    for (const at of [4000, 8000, 12_000, 16_000, 20_000, 24_000]) {
      const handle = await start(directStreamPlan(`sg-${at}`, shortGop, { audioIndex: 1, action: COPY, startPositionMs: at }), `sg-${at}`);
      await expectServed(handle, at, `short GOP, copy from ${at / 1000} s`, { minSegments: 1, retried: true });
    }
  }, 180_000);
});
