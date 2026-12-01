// HEVC sources with the parameter sets only in-band (an hvcC without arrays in the Matroska CodecPrivate):
// Direct Stream must rebuild the hvcC, every other source runs as before.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createParameterSetsCheck, hvccHasParameterSets, type ParameterSetsQuery } from '../src/modules/delivery/parameter-sets.ts';
import { fakeMkv, hvccWith as hvcc } from './helpers/delivery-builders.ts';

const COMPLETE = hvcc([{ type: 32, nalus: [24] }, { type: 33, nalus: [60] }, { type: 34, nalus: [7] }]);
/** What the dual-track DV P7 remux carries: the 23-byte header, numOfArrays 0. */
const EMPTY = hvcc([]);

describe('hvccHasParameterSets', () => {
  it('true only with a VPS, an SPS and a PPS', () => {
    expect(hvccHasParameterSets(COMPLETE)).toBe(true);
    expect(EMPTY.length).toBe(23);
    expect(hvccHasParameterSets(EMPTY)).toBe(false);
    expect(hvccHasParameterSets(hvcc([{ type: 33, nalus: [60] }, { type: 34, nalus: [7] }]))).toBe(false);
    expect(hvccHasParameterSets(hvcc([{ type: 32, nalus: [] }, { type: 33, nalus: [60] }, { type: 34, nalus: [7] }]))).toBe(false);
  });

  it('short or truncated records count as without them, never throw', () => {
    expect(hvccHasParameterSets(Buffer.alloc(0))).toBe(false);
    expect(hvccHasParameterSets(EMPTY.subarray(0, 22))).toBe(false);
    for (let n = 23; n < COMPLETE.length; n++) expect(hvccHasParameterSets(COMPLETE.subarray(0, n))).toBe(false);
  });
});

describe('createParameterSetsCheck', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pz-ps-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name: string, buf: Buffer): ParameterSetsQuery => {
    const absPath = join(dir, name);
    writeFileSync(absPath, buf);
    return { absPath, container: 'matroska', sizeBytes: buf.length, mtimeMs: 1, streamIndex: 0, codec: 'hevc' };
  };

  it('rebuilds for an HEVC track whose CodecPrivate has no parameter sets (or none at all)', async () => {
    const check = createParameterSetsCheck();
    expect(await check(file('empty.mkv', fakeMkv({ videoCodec: { id: 'V_MPEGH/ISO/HEVC', private: EMPTY } })))).toBe(true);
    expect(await check(file('none.mkv', fakeMkv({ videoCodec: { id: 'V_MPEGH/ISO/HEVC' } })))).toBe(true);
  });

  it('leaves alone complete HEVC, other codecs, other tracks, other containers', async () => {
    const check = createParameterSetsCheck();
    const ok = file('ok.mkv', fakeMkv({ videoCodec: { id: 'V_MPEGH/ISO/HEVC', private: COMPLETE } }));
    expect(await check(ok)).toBe(false);
    const empty = file('empty2.mkv', fakeMkv({ videoCodec: { id: 'V_MPEGH/ISO/HEVC', private: EMPTY } }));
    expect(await check({ ...empty, codec: 'h264' })).toBe(false);
    expect(await check({ ...empty, container: 'mp4' })).toBe(false);
    expect(await check({ ...empty, streamIndex: 1 })).toBe(false); // the audio track
    expect(await check({ ...empty, streamIndex: 5 })).toBe(false); // no such track
  });

  it('a missing file or a malformed header answers false and reports the error; only the malformed one is cached', async () => {
    const errors: unknown[] = [];
    const check = createParameterSetsCheck((err) => errors.push(err));
    const missing: ParameterSetsQuery = { absPath: join(dir, 'missing.mkv'), container: 'matroska', sizeBytes: 100, mtimeMs: 1, streamIndex: 0, codec: 'hevc' };
    expect(await check(missing)).toBe(false);
    // Now the file appears (same stamp): checked again, not answered from the cache.
    const buf = fakeMkv({ videoCodec: { id: 'V_MPEGH/ISO/HEVC', private: EMPTY } });
    writeFileSync(missing.absPath, buf);
    expect(await check({ ...missing, sizeBytes: buf.length })).toBe(true);
    const bad = file('bad.mkv', Buffer.from('not a matroska file at all'));
    expect(await check(bad)).toBe(false);
    expect(await check(bad)).toBe(false);
    expect(errors).toHaveLength(2);
  });

  it('answers from the cache for the same file version', async () => {
    const check = createParameterSetsCheck();
    const q = file('cached.mkv', fakeMkv({ videoCodec: { id: 'V_MPEGH/ISO/HEVC', private: EMPTY } }));
    expect(await check(q)).toBe(true);
    writeFileSync(q.absPath, fakeMkv({ videoCodec: { id: 'V_MPEGH/ISO/HEVC', private: COMPLETE } }));
    expect(await check(q)).toBe(true); // same stamp: cached
    expect(await check({ ...q, mtimeMs: 2, sizeBytes: fakeMkv({ videoCodec: { id: 'V_MPEGH/ISO/HEVC', private: COMPLETE } }).length })).toBe(false);
  });
});
