// A badly interleaved file (Blow-Up, 2026-12-02): the audio of a zone is stored up to tens of seconds after the
// video of the same time. Read as one input, in file order, the audio reached the muxer that late: with a
// converted track and delay_moov the first fragment of a run started in the zone held all that video (its moof
// overflowed ffmpeg's 32 KiB buffer and kept size 0 on the pipe: STREAM_FAILED), and a run crossing the zone
// emitted video-only fragments. The runs read the audio from a second input of the same file, which ffmpeg's
// scheduler keeps in step by timestamp. Here: every segment of a run started inside the zone, or crossing it,
// carries audio aligned with its video, in Direct Stream (converted and copied) and in the software Transcode.
// The fixture is generated (ffmpeg, then the MKV rewritten with the zone's audio moved); skipped without ffmpeg.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execa } from 'execa';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseInit } from '../src/modules/delivery/bmff.ts';
import type { MediaFacts } from '../src/shared/media-facts.ts';
import type { AudioAction, DirectStreamPlan, TranscodePlan } from '../src/shared/playback-plan.ts';
import type { StreamHandle } from '../src/shared/ports.ts';
import { harness, type Harness } from './helpers/delivery-harness.ts';
import { directStreamPlan, factsOf, ffmpeg, FFPROBE, samplesOf, skipNotice, tempDir, transcodePlan } from './helpers/delivery-media.ts';
import { audioLag, interleaveBadly } from './helpers/mkv-interleave.ts';

const skip = skipNotice('delivery-interleave', false);

/** Audio of [10 s, 50 s) stored just before the video at 50 s: up to 40 s late. */
const ZONE = { fromMs: 10_000, toMs: 50_000 };
/** How far a segment's audio may start or end from its video: frames, not seconds. */
const ALIGN_MS = 300;
const FLAC: AudioAction = { kind: 'convert', codec: 'flac', channels: 2, bitrateBps: null, layout: null };

describe.skipIf(skip !== null)('delivery: a badly interleaved file', () => {
  let root: string;
  let h: Harness;
  let facts: MediaFacts;

  beforeAll(async () => {
    root = tempDir('pzf-interleave-');
    // 60 s of H.264 at 120 fps (2 s GOPs, B-frames): 40 s of video is ~4800 samples, so a fragment holding it
    // has a moof well over 32 KiB. AC-3 stereo, as the real file, its tone changing every second.
    const src = join(root, 'src.mkv');
    await ffmpeg([
      '-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=120',
      '-f', 'lavfi', '-i', "aevalsrc='sin(2*PI*(220+110*floor(t))*t)':s=48000:c=stereo",
      '-t', '60',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '2', '-g', '240', '-keyint_min', '240', '-sc_threshold', '0',
      '-c:a', 'ac3', '-b:a', '192k',
      src,
    ]);
    writeFileSync(join(root, 'bad.mkv'), interleaveBadly(readFileSync(src), ZONE));
    facts = await factsOf(join(root, 'bad.mkv'), { rootName: 'Gen', relPath: 'bad.mkv' });
    h = await harness([{ name: 'Gen', path: root }]);
  }, 120_000);

  afterAll(async () => {
    await h?.close();
    if (root) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });

  const get = (url: string) => h.app.inject({ method: 'GET', url });
  const base = (handle: StreamHandle) => handle.locators.stream.replace(/main\.m3u8$/, '');
  const segUrl = (handle: StreamHandle, j: number) => `${base(handle)}seg-0-${String(j).padStart(5, '0')}.m4s`;

  async function start(plan: DirectStreamPlan | TranscodePlan, id: string): Promise<StreamHandle> {
    for (let i = 0; i < 120; i++) {
      const r = await h.delivery.port.start(plan, `s-${id}`);
      if (r.ok) return r.handle;
      if (r.code !== 'STREAM_PREPARING') throw new Error(`start failed: ${JSON.stringify(r)}`);
      await new Promise((res) => setTimeout(res, 250));
    }
    throw new Error('still preparing');
  }

  /**
   * Every segment from the run's first to the end: served, with audio whose first and last frame sit within
   * ALIGN_MS of the video's. A failure lists every segment's video and audio span.
   */
  async function checkRun(handle: StreamHandle, label: string): Promise<void> {
    const first = h.delivery.streamOf(handle.streamId)!.hls!.runInfo!.k;
    const media = (await get(`${base(handle)}media-0.m3u8`)).body;
    const count = media.split('\n').filter((l) => l.endsWith('.m4s')).length;
    const init = parseInit((await get(`${base(handle)}init-0.mp4`)).rawPayload);
    const video = init.tracks.find((t) => t.handler === 'vide')!.id;
    const audio = init.tracks.find((t) => t.handler === 'soun')!.id;
    const lines: string[] = [];
    let bad = 0;
    for (let j = first; j < count; j++) {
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
      const ok = a.length > 0 && Math.abs(aStart - vStart) <= ALIGN_MS && Math.abs(aEnd - vEnd) <= ALIGN_MS;
      if (!ok) bad++;
      lines.push(`  seg ${j}: video ${vStart.toFixed(0)}..${vEnd.toFixed(0)}, audio ${a.length ? `${aStart.toFixed(0)}..${aEnd.toFixed(0)}` : 'none'}${ok ? '' : '  <-- not aligned'}`);
    }
    expect(count - first, `${label}: segments`).toBeGreaterThan(3);
    expect(bad, `${label}: segments without aligned audio\n${lines.join('\n')}`).toBe(0);
    await h.delivery.port.stop({ streamId: handle.streamId }, 'stopped');
  }

  it('the fixture is badly interleaved: audio of the zone up to 40 s after its video, none elsewhere', async () => {
    const { stdout } = await execa(FFPROBE, ['-v', 'error', '-show_entries', 'packet=stream_index,pts_time,pos', '-of', 'json', join(root, 'bad.mkv')]);
    const packets = (JSON.parse(stdout) as { packets: { stream_index: number; pts_time: string; pos: string }[] }).packets.map((p) => ({
      stream: p.stream_index,
      ptsMs: Number(p.pts_time) * 1000,
      pos: Number(p.pos),
    }));
    const zone = audioLag(packets, 0, 1);
    expect(zone.maxLagMs).toBeGreaterThan(39_000);
    expect(zone.atMs).toBeLessThan(ZONE.fromMs + 100);
    const outside = audioLag(
      packets.filter((p) => p.stream === 0 || p.ptsMs < ZONE.fromMs || p.ptsMs >= ZONE.toMs),
      0,
      1,
    );
    // Outside the zone, ffmpeg's own interleaving by timestamp.
    expect(outside.maxLagMs).toBeLessThan(1000);
    expect(facts.durationMs).toBeGreaterThan(59_000);
  });

  it('Direct Stream, AC-3 → FLAC, started inside the zone: every segment carries its audio, no stream failure', async () => {
    await checkRun(await start(directStreamPlan('in-flac', facts, { audioIndex: 1, action: FLAC, startPositionMs: 20_000 }), 'in-flac'), 'DS flac from 20 s');
  }, 120_000);

  it('Direct Stream, AC-3 → FLAC, from the start across the zone', async () => {
    await checkRun(await start(directStreamPlan('from0-flac', facts, { audioIndex: 1, action: FLAC }), 'from0-flac'), 'DS flac from 0');
  }, 120_000);

  it('Direct Stream, AC-3 copied, started inside the zone', async () => {
    await checkRun(await start(directStreamPlan('in-copy', facts, { audioIndex: 1, action: { kind: 'copy' }, startPositionMs: 30_000 }), 'in-copy'), 'DS copy from 30 s');
  }, 120_000);

  it('software Transcode, AC-3 → AAC, started inside the zone', async () => {
    await checkRun(await start(transcodePlan('in-tx', facts, { audioIndex: 1, startPositionMs: 20_000 }), 'in-tx'), 'Transcode from 20 s');
  }, 180_000);
});
