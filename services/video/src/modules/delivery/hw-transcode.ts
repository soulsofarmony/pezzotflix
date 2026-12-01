// Hardware Transcode backend of Stream Delivery (ADR 0010 D1): the check of the whole GPU chain, the state the
// Decision Engine reads through the port (only 'ready' lets a source above 1080p be transcoded), and the
// re-checks after a failure, of the check or of a run (stderr class hwaccel). The check runs in child processes:
// a 1 s HEVC Main 10 PQ clip encoded with hevc_nvenc into the scratch, then decoded by NVDEC, scaled and
// tone-mapped by the D3 filters and encoded by h264_nvenc to null. 30 s at most, never blocking the startup.
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import type { HardwareTranscodeStatus } from '../../shared/ports.ts';
import { type ChildLike, type Spawn, terminate } from './process.ts';
import { HWACCEL_STDERR, HWDECODE_SETUP_STDERR, StderrRing } from './stderr.ts';
import { NVENC_HW_INPUT, nvencEncoderArgs, nvencVideoFilter } from './transcode-args.ts';

export type HardwareBackend = HardwareTranscodeStatus['backend'];

/** Hard limit of one check, both steps together (D1). */
export const HW_PROBE_TIMEOUT_MS = 30_000;
/** After a SIGKILL, how long the check waits for ffmpeg to exit before it gives up on it. */
export const HW_KILL_DEADLINE_MS = 5_000;
/** Waits before the next check while it keeps failing: 1, 5, 15 min, then every 15 min (D1). */
export const HW_REPROBE_DELAYS_MS: readonly number[] = [60_000, 300_000, 900_000];
/** The check's clip: small, so the check is quick; HEVC Main 10 tagged PQ/BT.2020, as a UHD source. */
const PROBE_SIZE = { width: 1280, height: 720, outWidth: 640, outHeight: 360, rate: 24 };
const REASON_MAX = 300;
/** A step whose ffmpeg did not exit within HW_KILL_DEADLINE_MS of its SIGKILL. */
const STUCK = 'ffmpeg non si è chiuso dopo SIGKILL';

export interface HwTimers {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (t: unknown) => void;
}

// Unref'd: a pending re-check never keeps the process alive.
const realTimers: HwTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
  clearTimeout: (t) => clearTimeout(t as NodeJS.Timeout),
};

export interface HardwareTranscodeDeps {
  backend: HardwareBackend;
  /** ffmpeg (FFMPEG_PATH); tests pass fakes. */
  spawn: Spawn;
  /** Scratch directory of the check's clip, created and deleted by each check. */
  dir: string;
  log: FastifyBaseLogger;
  timers?: HwTimers;
  timeoutMs?: number;
  killDeadlineMs?: number;
  delaysMs?: readonly number[];
}

/** Step 1: the clip, encoded by hevc_nvenc (the encoder side of the GPU and its 10-bit path). */
export function probeEncodeArgs(clip: string): string[] {
  const { width, height, rate } = PROBE_SIZE;
  return [
    '-nostdin', '-hide_banner', '-nostats', '-loglevel', 'error',
    '-f', 'lavfi', '-t', '1', '-i', `testsrc2=size=${width}x${height}:rate=${rate}`,
    // Tagged on the frames: ffmpeg 8 encodes the frames' colour properties, and the -color_trc output option alone
    // left the transfer unspecified (measured with jellyfin-ffmpeg 8.1.3), which tonemap_cuda refuses.
    '-vf', 'format=p010le,setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc:range=tv',
    '-c:v', 'hevc_nvenc', '-profile:v', 'main10',
    '-y', `file:${clip}`,
  ];
}

/** Step 2: the chain of a run (D3) on the clip: NVDEC, scale_cuda, tonemap_cuda, h264_nvenc, to null. */
export function probeChainArgs(clip: string): string[] {
  const { outWidth, outHeight, rate } = PROBE_SIZE;
  return [
    '-nostdin', '-hide_banner', '-nostats', '-loglevel', 'error',
    ...NVENC_HW_INPUT,
    '-i', `file:${clip}`,
    '-filter_complex', `[0:0]${nvencVideoFilter(outWidth, outHeight, 'to_sdr')}[v]`,
    '-map', '[v]',
    ...nvencEncoderArgs(outWidth, outHeight, rate, 4_000_000),
    '-f', 'null', '-',
  ];
}

/** A reason: without ffmpeg's context addresses ("[hevc @ 0x55d…]"), so the same failure reads the same; bounded. */
function clip(line: string): string {
  const s = line.replace(/ @ (?:0x)?[0-9a-f]+\]/gi, ']');
  return s.length > REASON_MAX ? `${s.slice(0, REASON_MAX - 1)}…` : s;
}

/** The device error a failed run named (the first hwaccel line), for the failed state's reason. */
export function hwaccelLine(stderr: string): string {
  const line = stderr.split(/\r?\n/).find((l) => HWACCEL_STDERR.test(l));
  return clip((line ?? stderr.split(/\r?\n/).filter((l) => l.trim()).at(-1) ?? '').trim());
}

export interface HardwareTranscode {
  /** A copy of the current state (port.hardwareTranscode). */
  status(): HardwareTranscodeStatus;
  /** The first check (backend none: nothing). Resolves with the state it settled on; never rejects. */
  start(): Promise<HardwareTranscodeStatus>;
  /** A run of the GPU chain failed with a device error: failed, and re-checks from the first delay. */
  lost(detail: string): void;
  /** Shutdown: no more checks, the running one killed, its clip deleted. */
  stop(): Promise<void>;
}

export function createHardwareTranscode(deps: HardwareTranscodeDeps): HardwareTranscode {
  const { backend, log } = deps;
  const timers = deps.timers ?? realTimers;
  const timeoutMs = deps.timeoutMs ?? HW_PROBE_TIMEOUT_MS;
  const killDeadlineMs = deps.killDeadlineMs ?? HW_KILL_DEADLINE_MS;
  const delays = deps.delaysMs ?? HW_REPROBE_DELAYS_MS;
  let state: HardwareTranscodeStatus = { backend, state: backend === 'none' ? 'off' : 'probing', reason: null };
  let stopped = false;
  /** Consecutive failures since the last ready: picks the next delay. */
  let failures = 0;
  let retry: unknown = null;
  let running: Promise<HardwareTranscodeStatus> | null = null;
  let child: ChildLike | null = null;
  /** Ends the wait for the running ffmpeg: set while a step waits, called when a kill is not obeyed in time. */
  let abandon: (() => void) | null = null;
  let lastLogged: string | null = null;

  /** SIGKILL, and a deadline: a process that does not exit (stuck in the driver) must not hold the check or the shutdown. */
  function kill(c: ChildLike): void {
    void terminate(c, 'discard');
    const t = timers.setTimeout(() => abandon?.(), killDeadlineMs);
    void c.exited.then(() => timers.clearTimeout(t));
  }

  const fail = (reason: string): void => {
    state = { backend, state: 'failed', reason };
    // Logged once per distinct reason: a GPU that stays unavailable is re-checked every 15 min for ever.
    if (reason !== lastLogged) log.warn({ backend, reason }, 'hardware transcode unavailable');
    else log.debug({ backend, reason }, 'hardware transcode still unavailable');
    lastLogged = reason;
    schedule();
  };

  function schedule(): void {
    if (stopped) return;
    if (retry !== null) timers.clearTimeout(retry);
    const delay = delays[Math.min(failures, delays.length - 1)] ?? HW_REPROBE_DELAYS_MS.at(-1)!;
    failures += 1;
    retry = timers.setTimeout(() => {
      retry = null;
      void probe();
    }, delay);
  }

  /** One step: null when ffmpeg exits 0, else what went wrong. */
  async function step(args: string[], timedOut: () => boolean): Promise<string | null> {
    if (stopped || timedOut()) return 'interrupted';
    const c = deps.spawn(args);
    child = c;
    const ring = new StderrRing(16 * 1024);
    c.stderr.on('data', (b: Buffer) => ring.push(b));
    c.stderr.on('error', () => {});
    c.stdout.on('error', () => {});
    c.stdout.resume();
    const gone = new Promise<'gone'>((resolve) => (abandon = () => resolve('gone')));
    const exit = await Promise.race([c.exited, gone]);
    abandon = null;
    child = null;
    if (exit === 'gone') return STUCK;
    if (exit.error) return exit.error;
    if (exit.exitCode === 0) return null;
    // At -loglevel error the first line is the cause ("No such filter: 'tonemap_cuda'"), the later ones its
    // consequences ("Error : Filter not found"); a device error, then a decoder setup one, wins wherever it is.
    const lines = ring
      .text()
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    return lines.find((l) => HWACCEL_STDERR.test(l)) ?? lines.find((l) => HWDECODE_SETUP_STDERR.test(l)) ?? lines[0] ?? `exit ${exit.exitCode ?? exit.signal ?? '?'}`;
  }

  async function check(): Promise<string | null> {
    let expired = false;
    const timer = timers.setTimeout(() => {
      expired = true;
      if (child) kill(child);
    }, timeoutMs);
    const file = join(deps.dir, 'probe.mkv');
    try {
      try {
        await mkdir(deps.dir, { recursive: true });
      } catch (err) {
        return `scratch non scrivibile: ${(err as NodeJS.ErrnoException).code ?? String(err)}`;
      }
      const encode = await step(probeEncodeArgs(file), () => expired);
      const chain = encode === null ? await step(probeChainArgs(file), () => expired) : null;
      const late = `nessuna risposta entro ${Math.round(timeoutMs / 1000)} s`;
      if (expired) return encode === STUCK || chain === STUCK ? `${late}, e ffmpeg non si è chiuso nemmeno forzato` : late;
      if (encode !== null) return `codifica HEVC 10 bit di prova: ${clip(encode)}`;
      if (chain !== null) return `decodifica, tone-mapping e codifica H.264: ${clip(chain)}`;
      return null;
    } finally {
      timers.clearTimeout(timer);
      await rm(deps.dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  }

  function probe(): Promise<HardwareTranscodeStatus> {
    if (running) return running;
    state = { backend, state: 'probing', reason: null };
    running = (async () => {
      let problem: string | null;
      try {
        problem = await check();
      } catch (err) {
        problem = err instanceof Error ? err.message : String(err);
      }
      // A shutdown during the check: nothing to record, nothing to schedule.
      if (stopped) return { ...state };
      if (problem === null) {
        failures = 0;
        lastLogged = null;
        state = { backend, state: 'ready', reason: null };
        log.info({ backend }, 'hardware transcode ready');
      } else {
        fail(`Verifica ${backend.toUpperCase()} non riuscita: ${problem}`);
      }
      return { ...state };
    })().finally(() => {
      running = null;
    });
    return running;
  }

  return {
    status: () => ({ ...state }),
    start: async () => (backend === 'none' || stopped ? { ...state } : probe()),
    lost(detail) {
      // Only a ready backend can be lost: a failed one is already re-checked, a check in progress decides itself.
      if (backend === 'none' || stopped || state.state !== 'ready') return;
      failures = 0;
      fail(`Errore della GPU durante una transcodifica: ${clip(detail)}`);
    },
    async stop() {
      stopped = true;
      if (retry !== null) timers.clearTimeout(retry);
      retry = null;
      if (child) kill(child);
      await running?.catch(() => {});
    },
  };
}
