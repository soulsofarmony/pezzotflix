// ffmpeg command of one Direct Stream run (ADR 0003 D4, D11, D13), pure. Video copied, audio from a second
// input of the same file (audioInputIndex), fragmented MP4 on stdout. Arguments are an array: never a shell
// string (ADR 0001 rule 3).
import type { AudioAction, AudioSource, DirectStreamPlan } from '../../shared/playback-plan.ts';

/**
 * -output_ts_offset of every run, in ms: output timestamps are the zero-based original timeline plus
 * this (StreamHandle.mediaTimestampOffsetMs), so pre-roll and encoder priming never go negative.
 */
export const OUTPUT_TS_OFFSET_MS = 10_000;

/** ffmpeg backs the -ss target off by 3/23 s when the video has B-frames (E3); 0.135 s lands on the keyframe. */
export const SEEK_COMPENSATION_S = 0.135;

/** -ss value that lands exactly on the keyframe at keyframeMs, given the next indexed keyframe. */
export function seekSeconds(keyframeMs: number, nextKeyframeMs: number | null): number {
  const comp = nextKeyframeMs === null ? SEEK_COMPENSATION_S : Math.min(SEEK_COMPENSATION_S, (nextKeyframeMs - keyframeMs) / 2000);
  return Math.round((keyframeMs / 1000 + comp) * 1e6) / 1e6;
}

/** Where a run starts: the -ss value and the zero-based time (ms) of the keyframe it lands on. */
export interface RunSeek {
  seekS: number;
  keyframeMs: number;
}

/** Output rate and encoder frame size (samples) of a converted track. */
export function audioFraming(action: Extract<AudioAction, { kind: 'convert' }>, source: Pick<AudioSource, 'sampleRate'>): { rate: number; frameSamples: number } {
  const src = source.sampleRate ?? 48_000;
  switch (action.codec) {
    case 'flac':
      return { rate: src, frameSamples: FLAC_FRAME_SAMPLES };
    case 'aac':
      return { rate: src <= 96_000 ? src : 48_000, frameSamples: 1024 };
    case 'eac3':
      return { rate: src === 32_000 || src === 44_100 ? src : 48_000, frameSamples: 1536 };
    case 'opus':
      return { rate: 48_000, frameSamples: 960 };
  }
}

/**
 * Fixed FLAC block size, so the frame grid is known (the encoder's default depends on the rate). 1152, not
 * 4608: 4608-sample frames of real 24-bit 5.1/7.1 audio exceed the 32 KiB input buffer of Android's
 * c2.android.flac.decoder and playback stops (ADR 0008, spike S5).
 */
const FLAC_FRAME_SAMPLES = 1152;

/**
 * Audio arguments. A conversion is anchored on the zero-based timeline (H-M1): aresample pads or trims
 * the decoded audio so its first sample sits on a whole encoder frame at or before the run's keyframe
 * (first_pts), so every run, whatever its seek, emits frames on the same PTS grid. Padding and priming
 * fall in the discarded pre-roll GOP. min_comp=1e-5 makes that start exact; later drift below
 * min_hard_comp (0.1 s) is left alone, as without the filter.
 *
 * The rate is always explicit (m1): the first aresample outputs exactly the rate the anchor is computed
 * in (the source rate, 48 kHz when unknown or when the codec needs it), whatever the decoder reports.
 *
 * Known limit (m6): a gap in the source audio shorter than min_hard_comp is not filled. A run that
 * starts after such a gap anchors on the grid and a run started before it carries the gap's offset, so
 * at a restart boundary after the gap the seam can reach the gap's length (up to 100 ms). Blu-ray
 * remuxes have continuous audio; broadcast captures may not.
 */
export function audioArgs(action: AudioAction, source: Pick<AudioSource, 'sampleRate' | 'codec'> = { sampleRate: 48_000, codec: '' }, anchorMs = 0): string[] {
  // AAC from MPEG-TS is ADTS, which MP4 does not take; the filter passes non-ADTS packets through.
  if (action.kind === 'copy') return source.codec === 'aac' ? ['-c:a', 'copy', '-bsf:a', 'aac_adtstoasc'] : ['-c:a', 'copy'];
  const { rate, frameSamples } = audioFraming(action, source);
  const firstPts = Math.max(0, Math.floor((anchorMs * rate) / 1000 / frameSamples)) * frameSamples;
  const filters = [
    `aresample=${rate}`,
    `aresample=async=1:min_comp=0.00001:first_pts=${firstPts}`,
    ...(action.codec !== 'flac' && action.layout ? [`aformat=channel_layouts=${action.layout}`] : []),
  ];
  const af = ['-af', filters.join(',')];
  switch (action.codec) {
    case 'flac':
      // The decoder's sample format keeps the source depth (s32 for 24 bit) and layout (7.1 stays 7.1).
      return [...af, '-c:a', 'flac', '-frame_size', String(FLAC_FRAME_SAMPLES)];
    case 'eac3':
      return [...af, '-c:a', 'eac3', '-b:a', String(action.bitrateBps)];
    case 'aac':
      return [...af, '-c:a', 'aac', '-b:a', String(action.bitrateBps)];
    case 'opus':
      return [...af, '-c:a', 'libopus', '-b:a', String(action.bitrateBps)];
  }
}

/**
 * Containers whose stream runs read the audio from a second input of the same file: video (and a burned image
 * track) from input 0, the selected audio track from input 1, each with the run's seek. ffmpeg's scheduler
 * reads the two inputs in step by timestamp, so the audio reaches the muxer with the video of the same time
 * even when the file stores it far later (a badly interleaved file: Blow-Up has audio up to 146 s after its
 * video). Read as one input, in file order, that audio came late: with delay_moov the first fragment waited
 * for it (a moof over ffmpeg's 32 KiB buffer, left with size 0 on the pipe), or the muxer flushed video-only
 * fragments. Cost: the file is read twice where the audio is (the page cache usually serves the second read).
 * Not for MPEG-TS and the other formats with timestamp discontinuities: ffmpeg rebases such an input on the
 * start of its own used streams (correct_input_start_times), so the two inputs would get different zeros, off
 * the original timeline (PTS - start_time); a transport stream is interleaved by its buffer model anyway.
 */
const SEPARATE_AUDIO_CONTAINERS: ReadonlySet<string> = new Set(['matroska', 'webm', 'mp4', 'mov']);

/** Input index of the audio of a stream run: 1 (a second input of the same file) or 0 (the video's input). */
export const audioInputIndex = (container: string): 0 | 1 => (SEPARATE_AUDIO_CONTAINERS.has(container) ? 1 : 0);

export const FMP4_MOVFLAGS = '+frag_keyframe+delay_moov+default_base_moof+frag_discont+negative_cts_offsets';

/**
 * One run: from the start of the file (seek null) or from an indexed keyframe with -noaccurate_seek.
 * The stream indexes come from the plan (-map <input>:<index>), which picks the same streams as the ADR's
 * -map 0:v:0 / -map 1:a:<n> without depending on the order of the other streams.
 * The audio comes from a second input of the same file, with the same seek (audioInputIndex).
 * rebuildHevcConfig: the source hvcC has no parameter sets (parameter-sets.ts). hevc_mp4toannexb turns the
 * samples into Annex B and empties the extradata; the mp4 muxer then builds the hvcC from the first packet
 * of the run (its VPS, SPS, PPS and SEIs) and writes length-prefixed samples again. The SEIs differ per
 * keyframe: HlsStream strips them from the init (stripHvccSei) so that restarts compare equal.
 */
export function directStreamArgs(plan: DirectStreamPlan, absPath: string, seek: RunSeek | null, opts: { rebuildHevcConfig?: boolean } = {}): string[] {
  const v = plan.video;
  const rebuild = opts.rebuildHevcConfig === true;
  const bsf = [...(rebuild ? ['hevc_mp4toannexb'] : []), ...(v.dolbyVision === 'remove_dovi' ? ['hevc_metadata=remove_dovi=1'] : [])];
  const input = [...(seek === null ? [] : ['-noaccurate_seek', '-ss', seek.seekS.toFixed(6)]), '-i', `file:${absPath}`];
  const audioInput = audioInputIndex(plan.file.container);
  return [
    '-nostdin',
    '-hide_banner',
    '-nostats',
    '-loglevel', 'warning',
    ...input,
    ...(plan.audio && audioInput === 1 ? input : []),
    '-map', `0:${v.source.streamIndex}`,
    ...(plan.audio ? ['-map', `${audioInput}:${plan.audio.source.streamIndex}`] : []),
    '-c:v', 'copy',
    ...(v.tag ? ['-tag:v', v.tag] : []),
    ...(bsf.length > 0 ? ['-bsf:v', bsf.join(',')] : []),
    ...(plan.audio ? audioArgs(plan.audio.action, plan.audio.source, seek?.keyframeMs ?? 0) : []),
    '-copyts',
    '-start_at_zero',
    '-avoid_negative_ts', 'disabled',
    '-output_ts_offset', String(OUTPUT_TS_OFFSET_MS / 1000),
    '-map_metadata', '-1',
    '-map_chapters', '-1',
    '-sn',
    '-dn',
    '-fflags', '+bitexact',
    '-f', 'mp4',
    '-movflags', FMP4_MOVFLAGS,
    'pipe:1',
  ];
}
