// The segmenter's rule (ADR 0003 D4) on synthetic fragments: keyframe PTS = tfdt + composition offset,
// discard the pre-roll, group by keyframe PTS (never tfdt), first kept keyframe = Bₖ within 1 ms.
import { describe, expect, it } from 'vitest';
import { parseInit } from '../src/modules/delivery/bmff.ts';
import { fragmentKeyframeMs, fragmentTimes, heldBoundary, SegmentGrouper } from '../src/modules/delivery/segmenter.ts';
import { fakeInit, fragment, heldFragment, NON_SYNC, SYNC, traf } from './helpers/delivery-builders.ts';

const init = parseInit(fakeInit());
const TS = 16_000;
/** A video fragment whose keyframe PTS is ptsMs; on an open GOP the tfdt is earlier (cts > 0). */
const videoFrag = (ptsMs: number, ctsMs = 0, firstSync = true) =>
  fragment(
    [traf(1, ((ptsMs + 10_000 - ctsMs) * TS) / 1000, [{ duration: 640, size: 1, flags: firstSync ? SYNC : NON_SYNC, cts: (ctsMs * TS) / 1000 }])],
    1,
  ).subarray(0, -9); // moof only
const audioOnly = () => fragment([traf(2, 480_000, [{ duration: 1024, size: 1 }])], 1).subarray(0, -9);

describe('fragmentKeyframeMs', () => {
  it('is tfdt + composition offset of the first sample, minus the 10 s offset', () => {
    expect(fragmentKeyframeMs(videoFrag(4000), init, 1)).toBe(4000);
    // Open GOP (t4): tfdt 13.504 s, keyframe PTS 13.629 s.
    expect(fragmentKeyframeMs(videoFrag(3629, 125), init, 1)).toBe(3629);
    // negative_cts_offsets: an IDR's PTS equals its DTS shifted back.
    expect(fragmentKeyframeMs(videoFrag(8000, -33), init, 1)).toBe(8000);
  });

  it('is null without a video traf or when the first video sample is not a sync sample', () => {
    expect(fragmentKeyframeMs(audioOnly(), init, 1)).toBeNull();
    expect(fragmentKeyframeMs(videoFrag(4000, 0, false), init, 1)).toBeNull();
  });
});

describe('fragmentTimes', () => {
  it('a fragment of one GOP: its keyframe, no later one, the audio start when asked for', () => {
    const one = heldFragment([4000], 6000, 4000);
    expect(fragmentTimes(one, init, 1)).toEqual({ keyframeMs: 4000, laterKeyframeMs: null, audioStartMs: null });
    expect(fragmentTimes(one, init, 1, 2)).toEqual({ keyframeMs: 4000, laterKeyframeMs: null, audioStartMs: 4000 });
  });

  it('a fragment kept open for a late audio track: the last keyframe inside it and where the audio starts', () => {
    const held = heldFragment([0, 1000, 2000, 3000, 4000, 5000], 6000, 5100);
    expect(fragmentTimes(held, init, 1, 2)).toEqual({ keyframeMs: 0, laterKeyframeMs: 5000, audioStartMs: 5100 });
    expect(fragmentTimes(heldFragment([0, 1000, 2000], 3000, null), init, 1, 2)).toEqual({ keyframeMs: 0, laterKeyframeMs: 2000, audioStartMs: null });
  });

  it('the later keyframe is a PTS too: tfdt plus the durations before it plus its composition offset', () => {
    const cts = (125 * TS) / 1000;
    const video = traf(1, ((3629 + 10_000 - 125) * TS) / 1000, [
      { duration: 640, size: 1, flags: SYNC, cts },
      { duration: 640, size: 1, flags: NON_SYNC, cts },
      { duration: 640, size: 1, flags: SYNC, cts },
    ]);
    expect(fragmentTimes(fragment([video], 3), init, 1)).toMatchObject({ keyframeMs: 3629, laterKeyframeMs: 3709 });
  });

  it('nothing without a leading keyframe', () => {
    expect(fragmentTimes(audioOnly(), init, 1, 2)).toMatchObject({ keyframeMs: null, laterKeyframeMs: null });
    expect(fragmentTimes(videoFrag(4000, 0, false), init, 1)).toMatchObject({ keyframeMs: null, laterKeyframeMs: null });
  });
});

describe('heldBoundary', () => {
  const starts = [0, 3000, 6000, 9000, 12_000];
  const t = (keyframeMs: number | null, laterKeyframeMs: number | null) => ({ keyframeMs, laterKeyframeMs, audioStartMs: null });

  it('a first fragment of one GOP holds nothing', () => {
    expect(heldBoundary(starts, 0, t(0, null))).toBeNull();
    expect(heldBoundary(starts, 0, t(null, null))).toBeNull();
  });

  it('from the start: the first boundary whose keyframe is inside the fragment', () => {
    expect(heldBoundary(starts, 0, t(0, 11_000))).toBe(1);
    expect(heldBoundary(starts, 0, t(0, 3000))).toBe(1);
    expect(heldBoundary(starts, 0, t(0, 2999.5))).toBe(1); // within the 1 ms tolerance
  });

  it('several GOPs that stop before the next boundary are fine: the audio is late by less than a segment', () => {
    expect(heldBoundary(starts, 0, t(0, 2000))).toBeNull();
    expect(heldBoundary(starts, 2, t(6000, 8000))).toBeNull();
  });

  it('a restart: the pre-roll fragment that runs past Bₖ, or the fragment at Bₖ that runs past Bₖ₊₁', () => {
    expect(heldBoundary(starts, 2, t(5000, 7000))).toBe(2);
    expect(heldBoundary(starts, 2, t(6000, 9000))).toBe(3);
    expect(heldBoundary(starts, 2, t(6001, 9000))).toBe(3); // on B₂ within the tolerance
  });

  it('boundaries before Bₖ do not count: that part of the run is discarded', () => {
    // A retry one segment earlier (k = 3, started at B₁): the fragment swallows B₂ but ends before B₃.
    expect(heldBoundary(starts, 3, t(3000, 8000))).toBeNull();
    expect(heldBoundary(starts, 3, t(3000, 9000))).toBe(3);
  });

  it('the last segment has no boundary after it', () => {
    expect(heldBoundary(starts, 4, t(12_000, 14_000))).toBeNull();
  });
});

describe('SegmentGrouper', () => {
  // B₀ = 0, B₁ = 3629, B₂ = 7258, B₃ = 10887 (off-grid keyframes), inner keyframes in between.
  const starts = [0, 3629, 7258, 10_887];

  it('run from 0: opens segment 0 at once, then each boundary keyframe', () => {
    const g = new SegmentGrouper(starts, 0);
    expect(g.place(null)).toEqual({ action: 'discard' }); // audio before the first keyframe
    expect(g.place(42)).toEqual({ action: 'open', segment: 0, closes: null });
    expect(g.place(1209)).toEqual({ action: 'append', segment: 0 });
    expect(g.place(null)).toEqual({ action: 'append', segment: 0 });
    expect(g.place(3629.4)).toEqual({ action: 'open', segment: 1, closes: 0 });
    expect(g.place(7258)).toEqual({ action: 'open', segment: 2, closes: 1 });
    expect(g.place(10_887)).toEqual({ action: 'open', segment: 3, closes: 2 });
    expect(g.place(12_000)).toEqual({ action: 'append', segment: 3 });
  });

  it('restart at k: discards the pre-roll GOP, keeps from Bₖ', () => {
    const g = new SegmentGrouper(starts, 2);
    expect(g.place(6048)).toEqual({ action: 'discard' }); // Kₖ, the keyframe before B₂
    expect(g.place(null)).toEqual({ action: 'discard' });
    expect(g.current).toBeNull();
    expect(g.place(7258.9)).toEqual({ action: 'open', segment: 2, closes: null });
    expect(g.current).toBe(2);
    expect(g.place(8467)).toEqual({ action: 'append', segment: 2 });
    expect(g.place(10_887)).toEqual({ action: 'open', segment: 3, closes: 2 });
  });

  it('a first kept keyframe more than 1 ms from Bₖ is a mismatch', () => {
    expect(new SegmentGrouper(starts, 2).place(7259.5)).toEqual({ action: 'mismatch', segment: 2, keyframeMs: 7259.5, expectedMs: 7258 });
    expect(new SegmentGrouper(starts, 2).place(8467)).toMatchObject({ action: 'mismatch', segment: 2 });
  });

  it('a keyframe past a boundary that never came is a mismatch (index and stream disagree)', () => {
    const g = new SegmentGrouper(starts, 0);
    g.place(0);
    expect(g.place(3700)).toEqual({ action: 'mismatch', segment: 1, keyframeMs: 3700, expectedMs: 3629 });
  });

  it('groups by keyframe PTS, not by tfdt: an open-GOP fragment whose tfdt is before Bₖ is kept', () => {
    const g = new SegmentGrouper(starts, 1);
    const kf = fragmentKeyframeMs(videoFrag(3629, 125), init, 1);
    expect(g.place(kf)).toEqual({ action: 'open', segment: 1, closes: null });
  });

  it('rejects a start segment outside the grid', () => {
    expect(() => new SegmentGrouper(starts, 4)).toThrow(RangeError);
  });
});
