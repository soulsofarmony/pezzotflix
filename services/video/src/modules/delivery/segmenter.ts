// The segmenter's grouping rule (ADR 0003 D4), pure. ffmpeg writes one fragment per video keyframe; a
// run for segment k starts one GOP early (pre-roll). Fragments are placed by the PTS of their keyframe on
// the original timeline (tfdt + composition offset of the first sample, minus the constant offset), never
// by tfdt: on an open GOP the tfdt comes about 125 ms before the keyframe PTS (t4).
import { type InitInfo, isSyncSample, parseMoof } from './bmff.ts';
import { OUTPUT_TS_OFFSET_MS } from './ffmpeg-args.ts';

/** ADR 0003 D4: the first kept keyframe must be Bₖ within 1 ms. */
export const KEYFRAME_TOLERANCE_MS = 1;

/**
 * Keyframe PTS of a fragment on the original timeline (ms), or null when its video traf does not start
 * with a sync sample (a fragment without video, or a continuation).
 */
export function fragmentKeyframeMs(moof: Buffer, init: InitInfo, videoTrackId: number): number | null {
  return fragmentTimes(moof, init, videoTrackId).keyframeMs;
}

/** Times of one fragment on the original timeline (ms), read from its moof. */
export interface FragmentTimes {
  /** PTS of the keyframe the video traf starts with; null without one (see fragmentKeyframeMs). */
  keyframeMs: number | null;
  /** PTS of the last sync sample after the first; null when the video traf holds one GOP, as ffmpeg cuts them. */
  laterKeyframeMs: number | null;
  /** DTS of the first audio sample; null when the fragment has no audio sample (or audioTrackId is null). */
  audioStartMs: number | null;
}

export function fragmentTimes(moof: Buffer, init: InitInfo, videoTrackId: number, audioTrackId: number | null = null): FragmentTimes {
  const trafs = parseMoof(moof, init);
  const toMs = (trackId: number, ticks: number): number => (ticks * 1000) / (init.tracks.find((t) => t.id === trackId)?.timescale ?? 1) - OUTPUT_TS_OFFSET_MS;
  const video = trafs.find((t) => t.trackId === videoTrackId);
  const first = video?.samples[0];
  let keyframeMs: number | null = null;
  let laterKeyframeMs: number | null = null;
  if (video && first && isSyncSample(first.flags)) {
    keyframeMs = toMs(videoTrackId, video.baseDecodeTime + first.cts);
    let dts = video.baseDecodeTime + first.duration;
    for (const s of video.samples.slice(1)) {
      if (isSyncSample(s.flags)) laterKeyframeMs = toMs(videoTrackId, dts + s.cts);
      dts += s.duration;
    }
  }
  const audio = audioTrackId === null ? undefined : trafs.find((t) => t.trackId === audioTrackId && t.samples.length > 0);
  return { keyframeMs, laterKeyframeMs, audioStartMs: audio && audioTrackId !== null ? toMs(audioTrackId, audio.baseDecodeTime) : null };
}

/**
 * The segment whose opening keyframe lies inside the first fragment of a run for segment k, or null (pure).
 * ffmpeg cuts a fragment at every video keyframe, so a fragment never holds the keyframe of a later
 * boundary, with one exception: with delay_moov the mp4 muxer leaves the first fragment of a run open
 * until every track has a packet. Only boundaries from Bₖ on count (the pre-roll before Bₖ is discarded
 * anyway), and only the first one after the fragment's own keyframe: keyframe times ascend.
 */
export function heldBoundary(starts: readonly number[], k: number, t: FragmentTimes, toleranceMs = KEYFRAME_TOLERANCE_MS): number | null {
  if (t.keyframeMs === null || t.laterKeyframeMs === null) return null;
  for (let j = Math.max(k, 1); j < starts.length; j++) {
    const b = starts[j]!;
    if (b <= t.keyframeMs + toleranceMs) continue;
    return t.laterKeyframeMs >= b - toleranceMs ? j : null;
  }
  return null;
}

export type SegmentDecision =
  | { action: 'discard' }
  | { action: 'append'; segment: number }
  /** Opens a segment; the previous one (if any) is complete. */
  | { action: 'open'; segment: number; closes: number | null }
  | { action: 'mismatch'; segment: number; keyframeMs: number; expectedMs: number };

/**
 * Places the fragments of one run into segments.
 * - starts[j] is Bⱼ (ms, original timeline) for j ≥ 1; starts[0] is ignored (segment 0 starts the file).
 * - A run for k > 0 discards fragments whose keyframe is before Bₖ; its first kept keyframe must be Bₖ.
 * - Later keyframes open segment j+1 exactly at Bⱼ₊₁; a keyframe past a boundary that never came means
 *   the index and the stream disagree.
 * - lateMs: how far after Bⱼ a boundary keyframe may be. Direct Stream boundaries are indexed keyframes
 *   (tolerance only); a Transcode forces its IDR on the first frame at or after Bⱼ, up to a frame late.
 */
export class SegmentGrouper {
  private cur: number | null = null;
  private readonly starts: readonly number[];
  private readonly k: number;
  private readonly tol: number;
  private readonly late: number;

  constructor(starts: readonly number[], startSegment: number, toleranceMs = KEYFRAME_TOLERANCE_MS, lateMs = toleranceMs) {
    if (startSegment < 0 || startSegment >= starts.length) throw new RangeError(`segment ${startSegment} out of range`);
    this.starts = starts;
    this.k = startSegment;
    this.tol = toleranceMs;
    this.late = Math.max(toleranceMs, lateMs);
  }

  /** Segment receiving fragments, null while still in the pre-roll. */
  get current(): number | null {
    return this.cur;
  }

  /** keyframeMs: the fragment's keyframe PTS, or null for a fragment that does not start with one. */
  place(keyframeMs: number | null): SegmentDecision {
    if (this.cur === null) {
      if (keyframeMs === null) return { action: 'discard' };
      if (this.k === 0) {
        this.cur = 0;
        return { action: 'open', segment: 0, closes: null };
      }
      const b = this.starts[this.k]!;
      if (keyframeMs < b - this.tol) return { action: 'discard' };
      if (keyframeMs - b > this.late) return { action: 'mismatch', segment: this.k, keyframeMs, expectedMs: b };
      this.cur = this.k;
      return { action: 'open', segment: this.k, closes: null };
    }
    if (keyframeMs === null) return { action: 'append', segment: this.cur };
    const next = this.cur + 1;
    if (next < this.starts.length && keyframeMs >= this.starts[next]! - this.tol) {
      if (keyframeMs - this.starts[next]! > this.late) {
        return { action: 'mismatch', segment: next, keyframeMs, expectedMs: this.starts[next]! };
      }
      const closes = this.cur;
      this.cur = next;
      return { action: 'open', segment: next, closes };
    }
    if (this.cur > 0 && keyframeMs < this.starts[this.cur]! - this.tol) {
      return { action: 'mismatch', segment: this.cur, keyframeMs, expectedMs: this.starts[this.cur]! };
    }
    return { action: 'append', segment: this.cur };
  }
}
