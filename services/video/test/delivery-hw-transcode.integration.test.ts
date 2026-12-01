// The GPU Transcode over real ffmpeg (ADR 0010 D3, plan 09 step 9), through Stream Delivery and its routes, on a
// synthetic HEVC Main 10 HDR10 source above 1080p (2560×1440, PQ tags, static HDR10 metadata in SEI from libx265,
// GOPs of 120 frames with B-frames, so the 4 s grid falls mid-GOP) with AC-3 5.1 converted to AAC 5.1 by the
// service's own audio arguments:
// - the check of hw-transcode.ts passes and the port reports ready;
// - a restart inside segment k (a new encode from Bₖ₋₁, mid-GOP, its first segment dropped) gives the reference's
//   init byte for byte and, at k..k+2, the same video frames on the same PTS and the same audio frames on the same
//   PTS (re-encoded video differs in bytes, as in software: ADR 0003 D4);
// - every boundary keyframe lands within transcodeLateMs after Bₖ;
// - the output is H.264 High 1920×1080 yuv420p BT.709, with no clli, mdcv or dvcC box, though the source frames
//   carry mastering display and content light metadata;
// - a source with the same metadata but untagged VUI (as a DV file's HDR10 base can be) is tone-mapped too: the
//   chain tags the frames itself (NVENC_TAG_PQ).
// Needs ffmpeg with libx265, hevc_nvenc, h264_nvenc, scale_cuda and tonemap_cuda (jellyfin-ffmpeg) and an NVIDIA
// GPU: the check decides, and the file is skipped with its reason otherwise (the host's Gyan build has no
// tonemap_cuda).
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execa } from 'execa';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHardwareTranscode } from '../src/modules/delivery/hw-transcode.ts';
import { execaSpawn } from '../src/modules/delivery/process.ts';
import { transcodeLateMs } from '../src/modules/delivery/transcode-args.ts';
import type { AudioAction, TranscodePlan } from '../src/shared/playback-plan.ts';
import type { StreamHandle } from '../src/shared/ports.ts';
import { harness, type Harness } from './helpers/delivery-harness.ts';
import { factsOf, ffmpeg, FFMPEG, FFPROBE, parseInit, type Sample, samplesOf, skipNotice, tempDir, transcodePlan } from './helpers/delivery-media.ts';

const TAG = 'delivery-hw-transcode';

async function gpuSkip(): Promise<string | null> {
  const tools = skipNotice(TAG, false);
  if (tools) return tools;
  const dir = tempDir('pzf-hwcheck-');
  try {
    const hw = createHardwareTranscode({ backend: 'nvenc', spawn: execaSpawn(FFMPEG), dir: join(dir, 'hwaccel'), log: pino({ level: 'silent' }) });
    const status = await hw.start();
    await hw.stop();
    if (status.state === 'ready') return null;
    const why = `the NVENC check is not ready with "${FFMPEG}": ${status.reason ?? status.state}`;
    process.stderr.write(`[${TAG}] skipped: ${why}\n`);
    return why;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const skip = await gpuSkip();

const AAC51: AudioAction = { kind: 'convert', codec: 'aac', channels: 6, bitrateBps: 640_000, layout: '5.1' };
const FPS = 24_000 / 1001;
const SIZE = { width: 2560, height: 1440 };
/** Static HDR10 metadata written by libx265 as SEI (mastering display BT.2020/D65 1000 nits, MaxCLL 1000, MaxFALL 400). */
const X265_HDR10 = 'hdr10=1:repeat-headers=1:master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1):max-cll=1000,400:scenecut=0:log-level=error';
const PQ_FRAMES = 'setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc:range=tv';

/** HEVC Main 10 from libx265, 120-frame GOPs with 3 B-frames, AC-3 5.1; tagged: PQ/BT.2020 in the VUI. */
async function makeSource(path: string, seconds: number, tagged: boolean): Promise<void> {
  await ffmpeg([
    '-f', 'lavfi', '-i', `testsrc2=size=${SIZE.width}x${SIZE.height}:rate=24000/1001`,
    '-f', 'lavfi', '-i', "aevalsrc='0.5*sin(2*PI*440*t)':s=48000:c=5.1(side)",
    '-t', String(seconds),
    '-map', '0:v', '-map', '1:a',
    // Tagged on the frames: ffmpeg 8 encodes the frames' colour properties (see probeEncodeArgs).
    '-vf', tagged ? `format=yuv420p10le,${PQ_FRAMES}` : 'format=yuv420p10le',
    '-c:v', 'libx265', '-preset', 'ultrafast', '-profile:v', 'main10', '-g', '120', '-bf', '3', '-x265-params', X265_HDR10,
    '-c:a', 'ac3', '-b:a', '448k',
    path,
  ]);
}

describe.skipIf(skip !== null)('delivery: GPU Transcode on a generated HDR10 source above 1080p', () => {
  let lib: string;
  let work: string;
  let h: Harness;
  const notes: string[] = [];

  beforeAll(async () => {
    [lib, work] = [tempDir('pzf-hwtx-lib-'), tempDir('pzf-hwtx-work-')];
    await makeSource(join(lib, 'uhd.mkv'), 32, true);
    await makeSource(join(lib, 'untagged.mkv'), 8, false);
    h = await harness([{ name: 'Gen', path: lib }], { env: { TRANSCODE_HWACCEL: 'nvenc', DELIVERY_AHEAD_S: '8' } });
  }, 600_000);

  afterAll(async () => {
    await h?.close();
    for (const dir of [lib, work]) if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    if (notes.length > 0) process.stderr.write(`[${TAG}]\n${notes.map((n) => `  ${n}`).join('\n')}\n`);
  });

  const get = (url: string) => h.app.inject({ method: 'GET', url });
  const base = (handle: StreamHandle) => handle.locators.stream.replace(/main\.m3u8$/, '');
  const segName = (j: number) => `seg-0-${String(j).padStart(5, '0')}.m4s`;
  async function segment(handle: StreamHandle, j: number): Promise<Buffer> {
    const r = await get(`${base(handle)}${segName(j)}`);
    if (r.statusCode !== 200) throw new Error(`${segName(j)}: ${r.statusCode} ${JSON.stringify(await h.delivery.port.status({ streamId: handle.streamId }))}`);
    return r.rawPayload;
  }
  const initOf = async (handle: StreamHandle) => (await get(`${base(handle)}init-0.mp4`)).rawPayload;
  async function planOf(name: string, startPositionMs: number): Promise<TranscodePlan> {
    const facts = await factsOf(join(lib, name), { rootName: 'Gen', relPath: name });
    return transcodePlan(name.replace(/\.mkv$/, ''), facts, { width: 1920, height: 1080, maxBitrateBps: 20_000_000, action: AAC51, startPositionMs, pipeline: 'nvenc' });
  }
  async function start(plan: TranscodePlan): Promise<{ handle: StreamHandle; ms: number }> {
    const t0 = Date.now();
    const r = await h.delivery.port.start(plan, `s-${Math.random()}`);
    if (!r.ok) throw new Error(`start failed: ${JSON.stringify(r)}`);
    return { handle: r.handle, ms: Date.now() - t0 };
  }
  async function startUhd(startPositionMs = 0): Promise<{ handle: StreamHandle; ms: number }> {
    const plan = await planOf('uhd.mkv', startPositionMs);
    expect(plan.video).toMatchObject({ toneMap: 'to_sdr', source: { hdr: 'HDR10', ...SIZE } });
    return start(plan);
  }
  /** The first two segments as one MP4 file, probed: the output's video stream and its first audio stream. */
  async function probeOutput(handle: StreamHandle, name: string) {
    const initBytes = await initOf(handle);
    const path = join(work, name);
    writeFileSync(path, Buffer.concat([initBytes, await segment(handle, 0), await segment(handle, 1)]));
    await h.delivery.port.stop({ streamId: handle.streamId }, 'stopped');
    const probe = await execa(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,profile,width,height,pix_fmt,color_transfer,color_primaries,color_space', '-of', 'json', path]);
    const [video] = (JSON.parse(probe.stdout) as { streams: Record<string, unknown>[] }).streams;
    const audio = await execa(FFPROBE, ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name,channels', '-of', 'csv=p=0', path]);
    return { initBytes, video, audio: audio.stdout.trim() };
  }
  const BT709_1080 = { codec_name: 'h264', profile: 'High', width: 1920, height: 1080, pix_fmt: 'yuv420p', color_transfer: 'bt709', color_primaries: 'bt709', color_space: 'bt709' };
  const noHdrBoxes = (init: Buffer) => {
    for (const box of ['clli', 'mdcv', 'dvcC', 'dvvC']) expect(init.includes(Buffer.from(box, 'latin1')), box).toBe(false);
  };

  it('the check passes through the service: the port reports nvenc ready', async () => {
    expect(h.delivery.port.hardwareTranscode()).toEqual({ backend: 'nvenc', state: 'probing', reason: null });
    const t0 = Date.now();
    expect(await h.delivery.startHardwareCheck()).toEqual({ backend: 'nvenc', state: 'ready', reason: null });
    notes.push(`check: ready in ${Date.now() - t0} ms`);
  }, 60_000);

  it('the source carries static HDR10 metadata on its frames and a GOP off the 4 s grid', async () => {
    const frames = await execa(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-read_intervals', '%+#1', '-show_frames', '-show_entries', 'frame=side_data_list,color_transfer', '-of', 'json', join(lib, 'uhd.mkv')]);
    const [frame] = (JSON.parse(frames.stdout) as { frames: { color_transfer?: string; side_data_list?: { side_data_type: string }[] }[] }).frames;
    const sideData = (frame?.side_data_list ?? []).map((s) => s.side_data_type);
    expect(sideData).toContain('Mastering display metadata');
    expect(sideData).toContain('Content light level metadata');
    expect(frame?.color_transfer).toBe('smpte2084');
    const keys = await execa(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-skip_frame', 'nokey', '-show_entries', 'frame=pts_time', '-of', 'csv=p=0', join(lib, 'uhd.mkv')]);
    const keyTimes = keys.stdout
      .trim()
      .split(/\r?\n/)
      .map((l) => Number(l.split(',')[0]));
    expect(keyTimes.slice(0, 3).map((t) => Math.round(t * 1000))).toEqual([0, 5005, 10010]);
  }, 60_000);

  it('restarts inside segments 2 and 4 (from mid-GOP) match the run from 0: init bytes, video frames and PTS, audio PTS; keyframes on the grid', async () => {
    const restarts: { k: number; init: Buffer; segs: Buffer[] }[] = [];
    for (const at of [9_000, 17_300]) {
      const { handle, ms } = await startUhd(at);
      const hls = h.delivery.streamOf(handle.streamId)!.hls!;
      const k = hls.runInfo!.k;
      expect(k, `restart at ${at} ms`).toBe(Math.floor(at / 4000));
      const segs = [];
      for (const j of [k, k + 1, k + 2]) segs.push(await segment(handle, j));
      expect(hls.segmentRun(k - 1), 'the pre-roll segment is encoded and dropped').toBeNull();
      restarts.push({ k, init: await initOf(handle), segs });
      notes.push(`restart at ${at} ms (k=${k}): init in ${ms} ms`);
      await h.delivery.port.stop({ streamId: handle.streamId }, 'stopped');
    }

    const { handle: ref, ms } = await startUhd(0);
    notes.push(`run from 0: init in ${ms} ms`);
    const initBytes = await initOf(ref);
    const init = parseInit(initBytes);
    const video = init.tracks.find((t) => t.handler === 'vide')!.id;
    const audio = init.tracks.find((t) => t.handler === 'soun')!.id;
    const refSegs: Buffer[] = [];
    const runs = new Set<number>();
    for (let j = 0; j <= 6; j++) {
      refSegs.push(await segment(ref, j));
      runs.add(h.delivery.streamOf(ref.streamId)!.hls!.segmentRun(j)!);
    }
    expect(runs.size, 'the reference is one run').toBe(1);
    await h.delivery.port.stop({ streamId: ref.streamId }, 'stopped');

    const of = (s: Buffer, track: number): Sample[] => samplesOf(s, init).filter((x) => x.track === track);
    // Every segment starts with an IDR on the grid, never early, at most transcodeLateMs late.
    const late = refSegs.map((s, j) => of(s, video)[0]!.pts - j * 4000);
    for (const [j, s] of refSegs.entries()) expect(of(s, video)[0]!.sync, `${segName(j)} starts with an IDR`).toBe(true);
    for (const l of late) {
      expect(l).toBeGreaterThanOrEqual(-0.01);
      expect(l).toBeLessThanOrEqual(transcodeLateMs(FPS));
    }
    notes.push(`boundary keyframes late by ${late.map((l) => l.toFixed(1)).join(' / ')} ms (limit ${transcodeLateMs(FPS)} ms)`);

    for (const r of restarts) {
      expect(r.init.equals(initBytes), `k=${r.k}: init`).toBe(true);
      for (let i = 0; i < 3; i++) {
        const j = r.k + i;
        const [a, b] = [of(r.segs[i]!, video), of(refSegs[j]!, video)];
        expect(a.length, `video frames of ${segName(j)}`).toBe(b.length);
        expect(a[0]!.sync, `${segName(j)} of the restart starts with an IDR`).toBe(true);
        expect(Math.max(...a.map((s, n) => Math.abs(s.pts - b[n]!.pts))), `video PTS of ${segName(j)}`).toBeLessThan(0.001);
        const [x, y] = [of(r.segs[i]!, audio), of(refSegs[j]!, audio)];
        expect(x.length, `audio frames of ${segName(j)}`).toBe(y.length);
        expect(Math.max(...x.map((s, n) => Math.abs(s.pts - y[n]!.pts))), `audio PTS of ${segName(j)}`).toBeLessThanOrEqual(1);
      }
    }
  }, 600_000);

  it('the output is H.264 High 1080p yuv420p BT.709 with no HDR or DV box in the init', async () => {
    const { handle } = await startUhd(0);
    const out = await probeOutput(handle, 'out.mp4');
    expect(out.video).toMatchObject(BT709_1080);
    noHdrBoxes(out.initBytes);
    expect(out.audio).toBe('aac,6');
  }, 120_000);

  it('untagged VUI with HDR10 metadata (a DV file with an HDR10 base): the chain tags the frames, the tone-map runs', async () => {
    const plan = await planOf('untagged.mkv', 0);
    // The facts read SDR from the VUI; a DV file's facts say HDR10 from its configuration record instead.
    plan.video.source = { ...plan.video.source, hdr: 'HDR10' };
    plan.video.toneMap = 'to_sdr';
    const { handle, ms } = await start(plan);
    notes.push(`untagged source: init in ${ms} ms`);
    const out = await probeOutput(handle, 'untagged.mp4');
    expect(out.video).toMatchObject(BT709_1080);
    noHdrBoxes(out.initBytes);
  }, 120_000);
});
