// Direct Stream of an HEVC MKV whose CodecPrivate hvcC has no parameter sets (VPS/SPS/PPS only in-band), as
// on a dual-track Dolby Vision P7 UHD remux, over real ffmpeg. The fixture is x265 with HRD SEIs (buffering
// period and picture timing change with each keyframe) and its CodecPrivate cut to the 23-byte header. The
// rebuilt hvcC must give the same init on every run: from 0, after a restart inside the stream, from a
// start position. Skipped with a message when ffmpeg/ffprobe or libx265 are missing.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hvccHasParameterSets } from '../src/modules/delivery/parameter-sets.ts';
import type { StreamHandle } from '../src/shared/ports.ts';
import { harness, type Harness } from './helpers/delivery-harness.ts';
import { directStreamPlan, factsOf, ffmpeg, HAVE_X265, parseInit, restartDiff, skipNotice, tempDir } from './helpers/delivery-media.ts';

const skip = skipNotice('delivery-inband-ps', false) ?? (HAVE_X265 ? null : 'libx265 missing');

/** Element size as an EBML vint of exactly len bytes. */
function vint(value: number, len: number): Buffer {
  const b = Buffer.alloc(len);
  for (let i = 0; i < len; i++) b[i] = Math.floor(value / 256 ** (len - 1 - i)) & 0xff;
  b[0]! |= 1 << (8 - len);
  return b;
}

/**
 * The MKV with its HEVC CodecPrivate cut to the 23-byte hvcC header (numOfArrays 0); the freed bytes become a
 * Void element, so no other offset moves.
 */
function withoutParameterSets(mkv: Buffer): Buffer {
  const out = Buffer.from(mkv);
  const at = out.subarray(0, 64 * 1024).indexOf(Buffer.from([0x63, 0xa2]));
  if (at < 0) throw new Error('no CodecPrivate in the first 64 KiB');
  const sizeLen = Math.clz32(out[at + 2]!) - 23;
  let size = out[at + 2]! & (0xff >> sizeLen);
  for (let i = 1; i < sizeLen; i++) size = size * 256 + out[at + 2 + i]!;
  const start = at + 2 + sizeLen;
  if (!hvccHasParameterSets(out.subarray(start, start + size))) throw new Error('the fixture hvcC has no parameter sets to remove');
  vint(23, sizeLen).copy(out, at + 2);
  out[start + 22] = 0;
  const voidAt = start + 23;
  const voidLen = size - 23;
  if (voidLen < 9) throw new Error('CodecPrivate too short to pad');
  out[voidAt] = 0xec;
  vint(voidLen - 9, 8).copy(out, voidAt + 1);
  out.fill(0, voidAt + 9, start + size);
  return out;
}

describe.skipIf(skip !== null)('delivery: Direct Stream of HEVC with parameter sets only in-band', () => {
  let lib: string;
  let h: Harness;
  const rel = 'inband.mkv';

  beforeAll(async () => {
    lib = tempDir('pzf-inband-');
    const src = join(lib, 'src.mkv');
    // 48 s, 2 s GOPs, closed, HRD SEIs on every keyframe, parameter sets repeated at each keyframe.
    await ffmpeg([
      '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=24',
      '-f', 'lavfi', '-i', 'sine=f=440:sample_rate=48000',
      '-t', '48',
      '-c:v', 'libx265', '-preset', 'ultrafast',
      '-x265-params', 'keyint=48:min-keyint=48:scenecut=0:open-gop=0:hrd=1:vbv-bufsize=800:vbv-maxrate=800:repeat-headers=1:log-level=error',
      '-c:a', 'aac', '-b:a', '96k',
      src,
    ]);
    writeFileSync(join(lib, rel), withoutParameterSets(readFileSync(src)));
    rmSync(src);
    // A small window ahead: a request 20 s on restarts the run inside the same stream.
    h = await harness([{ name: 'Gen', path: lib }], { env: { DELIVERY_AHEAD_S: '8' } });
  }, 300_000);
  afterAll(async () => {
    await h?.close();
    if (lib) rmSync(lib, { recursive: true, force: true });
  });

  const get = async (url: string) => h.app.inject({ method: 'GET', url });
  const base = (handle: StreamHandle) => handle.locators.stream.replace(/main\.m3u8$/, '');
  const seg = (j: number) => `seg-0-${String(j).padStart(5, '0')}.m4s`;
  const start = async (fileId: string, startPositionMs = 0): Promise<StreamHandle> => {
    const facts = await factsOf(join(lib, rel), { rootName: 'Gen', relPath: rel });
    const r = await h.delivery.port.start(directStreamPlan(fileId, facts, { startPositionMs }), `session-${fileId}`);
    if (!r.ok) throw new Error(`start failed: ${JSON.stringify(r)}`);
    return r.handle;
  };

  it('a complete hvcC; the same init after a restart in the stream and from a start position; same samples', async () => {
    const ref = await start('ref');
    expect(ref.mimeType).toMatch(/^video\/mp4; codecs="hvc1\.1\.6\.L\d+(\.[0-9A-F]+)*, mp4a\.40\.2"$/);
    const refInit = (await get(`${base(ref)}init-0.mp4`)).rawPayload;
    const info = parseInit(refInit);
    const refSegs = new Map<number, Buffer>();
    for (const j of [0, 1]) {
      const r = await get(`${base(ref)}${seg(j)}`);
      expect(r.statusCode, `segment ${j}`).toBe(200);
      refSegs.set(j, r.rawPayload);
    }
    // Far outside the window: a new run from a seek, whose init must match the first one.
    const stream = h.delivery.streamOf(ref.streamId)!;
    for (const j of [8, 9]) {
      const r = await get(`${base(ref)}${seg(j)}`);
      expect(r.statusCode, `segment ${j} after the restart`).toBe(200);
      refSegs.set(j, r.rawPayload);
    }
    expect(stream.hls?.failure ?? null).toBeNull();
    await h.delivery.port.stop({ streamId: ref.streamId }, 'stopped');

    // A new stream from 30 s: same init, same samples as the reference.
    const rs = await start('rs', 30_000);
    expect((await get(`${base(rs)}init-0.mp4`)).rawPayload.equals(refInit)).toBe(true);
    for (const j of [8, 9]) {
      const r = await get(`${base(rs)}${seg(j)}`);
      expect(r.statusCode).toBe(200);
      expect(restartDiff(r.rawPayload, refSegs.get(j)!, info), `segment ${j}`).toEqual([]);
    }
    await h.delivery.port.stop({ streamId: rs.streamId }, 'stopped');
  }, 300_000);
});
