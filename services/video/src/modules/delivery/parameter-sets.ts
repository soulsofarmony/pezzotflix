// HEVC sources whose Matroska CodecPrivate (hvcC) carries no VPS/SPS/PPS: the parameter sets are only
// in-band, at every keyframe (seen on a dual-track Dolby Vision P7 UHD remux). ffmpeg's mp4 muxer then
// writes an empty hvcC: there is no codec string for the playlist, and a decoder that takes its
// configuration from the sample entry (MSE) cannot start. Direct Stream rebuilds the hvcC from the first
// keyframe of each run (hevc_mp4toannexb, see ffmpeg-args.ts, and stripHvccSei in bmff.ts); the video is
// still copied.
import { open } from 'node:fs/promises';
import { EbmlError, fileByteSource, readMatroskaIndex } from './ebml.ts';

const VPS = 32;
const SPS = 33;
const PPS = 34;

/**
 * True when an HEVCDecoderConfigurationRecord (ISO/IEC 14496-15 §8.3.3) holds at least one VPS, SPS and
 * PPS. A record that is short or malformed, or misses any of the three, counts as without them (the
 * rebuild then takes all three from the stream).
 */
export function hvccHasParameterSets(b: Buffer): boolean {
  if (b.length < 23) return false;
  const found = new Set<number>();
  let o = 23;
  for (let i = 0, arrays = b[22]!; i < arrays; i++) {
    if (o + 3 > b.length) return false;
    const type = b[o]! & 0x3f;
    const count = b.readUInt16BE(o + 1);
    o += 3;
    for (let n = 0; n < count; n++) {
      if (o + 2 > b.length) return false;
      const len = b.readUInt16BE(o);
      o += 2 + len;
      if (o > b.length) return false;
      if (len > 0) found.add(type);
    }
  }
  return found.has(VPS) && found.has(SPS) && found.has(PPS);
}

export interface ParameterSetsQuery {
  absPath: string;
  container: string;
  sizeBytes: number;
  mtimeMs: number;
  /** ffprobe stream index, which is the position in Tracks for Matroska. */
  streamIndex: number;
  codec: string;
}

const MAX_CACHED = 256;

/**
 * Tells whether a Direct Stream must rebuild the HEVC configuration. Reads only the Matroska Tracks (no
 * Cues), once per file version. Any doubt (not HEVC, not Matroska, unreadable or malformed header) answers
 * false: the stream runs as before.
 */
export function createParameterSetsCheck(onError: (err: unknown, q: ParameterSetsQuery) => void = () => {}) {
  const cache = new Map<string, boolean>();
  return async function needsHevcConfigRebuild(q: ParameterSetsQuery): Promise<boolean> {
    if (q.codec !== 'hevc' || (q.container !== 'matroska' && q.container !== 'webm')) return false;
    const key = `${q.absPath}\n${q.sizeBytes}\n${q.mtimeMs}\n${q.streamIndex}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    let result = false;
    try {
      const fh = await open(q.absPath, 'r');
      try {
        const mkv = await readMatroskaIndex(fileByteSource(fh, q.sizeBytes), { cues: false });
        const track = mkv.tracks[q.streamIndex];
        result = track !== undefined && track.type === 1 && track.codecId === 'V_MPEGH/ISO/HEVC' && !hvccHasParameterSets(track.codecPrivate ?? Buffer.alloc(0));
      } finally {
        await fh.close();
      }
    } catch (err) {
      onError(err, q);
      // A file error may be transient: only a malformed header is remembered.
      if (!(err instanceof EbmlError)) return false;
    }
    if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value!);
    cache.set(key, result);
    return result;
  };
}
