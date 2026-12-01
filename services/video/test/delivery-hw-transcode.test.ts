// The hardware Transcode check (ADR 0010 D1) with a fake ffmpeg and manual timers: off for backend none, the two
// steps of the check and their arguments, ready, failed with a reason (a step, a missing ffmpeg, the 30 s limit),
// re-checks at 1, 5, 15 min then every 15, a GPU lost by a run, and the shutdown.
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { createHardwareTranscode, HW_KILL_DEADLINE_MS, HW_PROBE_TIMEOUT_MS, HW_REPROBE_DELAYS_MS, hwaccelLine, type HwTimers, probeChainArgs, probeEncodeArgs } from '../src/modules/delivery/hw-transcode.ts';
import type { ChildLike, ExitInfo } from '../src/modules/delivery/process.ts';
import { NVENC_TAG_PQ, NVENC_TONEMAP } from '../src/modules/delivery/transcode-args.ts';

/** What one ffmpeg of the check does: exit with a code and stderr, fail to spawn, hang until killed, or never exit. */
type Step = { code: number; stderr?: string } | { error: string } | { hang: true } | { stuck: true };

interface Spawned {
  args: readonly string[];
  signals: string[];
}

function fakeSpawn(steps: Step[]) {
  const spawned: Spawned[] = [];
  const spawn = (args: readonly string[]): ChildLike => {
    const step = steps[spawned.length] ?? steps.at(-1) ?? { code: 0 };
    const rec: Spawned = { args, signals: [] };
    spawned.push(rec);
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    let exit!: (e: ExitInfo) => void;
    const exited = new Promise<ExitInfo>((r) => (exit = r));
    const end = (e: ExitInfo) => {
      stdout.end();
      stderr.end();
      exit(e);
    };
    if ('hang' in step || 'stuck' in step) {
      // Exits only when killed, or never (stuck in the driver).
    } else if ('error' in step) {
      queueMicrotask(() => end({ exitCode: null, signal: null, error: step.error }));
    } else {
      queueMicrotask(() => {
        if (step.stderr) stderr.write(step.stderr);
        end({ exitCode: step.code, signal: null, error: null });
      });
    }
    return {
      stdout,
      stderr,
      exited,
      kill: (signal) => {
        rec.signals.push(signal);
        if (!('stuck' in step)) end({ exitCode: null, signal, error: null });
        return true;
      },
    };
  };
  return { spawn, spawned };
}

/** Timers fired by the test. */
function manualTimers() {
  let next = 0;
  const pending = new Map<number, { fn: () => void; ms: number }>();
  const timers: HwTimers = {
    setTimeout: (fn, ms) => {
      pending.set(++next, { fn, ms });
      return next;
    },
    clearTimeout: (t) => void pending.delete(t as number),
  };
  return {
    timers,
    /** Delays of the timers waiting, in the order they were set. */
    delays: () => [...pending.values()].map((p) => p.ms),
    /** Fires the oldest timer of this delay. */
    fire(ms: number) {
      const found = [...pending.entries()].find(([, p]) => p.ms === ms);
      if (!found) throw new Error(`no timer of ${ms} ms; waiting: ${[...pending.values()].map((p) => p.ms).join(', ')}`);
      pending.delete(found[0]);
      found[1].fn();
    },
  };
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(steps: Step[], backend: 'none' | 'nvenc' = 'nvenc') {
  const root = mkdtempSync(join(tmpdir(), 'pzf-hw-'));
  dirs.push(root);
  const dir = join(root, 'hwaccel');
  const ff = fakeSpawn(steps);
  const clock = manualTimers();
  const hw = createHardwareTranscode({ backend, spawn: ff.spawn, dir, log: pino({ level: 'silent' }), timers: clock.timers });
  return { hw, ff, clock, dir };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('hardware Transcode check (ADR 0010 D1)', () => {
  it('backend none: off, no ffmpeg, no timer; lost() does nothing', async () => {
    const { hw, ff, clock } = setup([{ code: 0 }], 'none');
    expect(hw.status()).toEqual({ backend: 'none', state: 'off', reason: null });
    expect(await hw.start()).toEqual({ backend: 'none', state: 'off', reason: null });
    hw.lost('CUDA_ERROR_NO_DEVICE');
    expect(hw.status().state).toBe('off');
    expect(ff.spawned).toHaveLength(0);
    expect(clock.delays()).toEqual([]);
  });

  it('nvenc: probing until the check ends, then ready; two steps, the clip in the scratch, deleted after', async () => {
    const { hw, ff, clock, dir } = setup([{ code: 0 }, { code: 0 }]);
    expect(hw.status()).toEqual({ backend: 'nvenc', state: 'probing', reason: null });
    const settled = hw.start();
    expect(hw.status().state).toBe('probing');
    expect(await settled).toEqual({ backend: 'nvenc', state: 'ready', reason: null });
    expect(hw.status()).toEqual({ backend: 'nvenc', state: 'ready', reason: null });
    expect(ff.spawned.map((s) => s.args)).toEqual([probeEncodeArgs(join(dir, 'probe.mkv')), probeChainArgs(join(dir, 'probe.mkv'))]);
    expect(existsSync(dir)).toBe(false);
    // The 30 s limit was cleared, and no re-check is pending.
    expect(clock.delays()).toEqual([]);
  });

  it('the steps: hevc_nvenc Main 10 tagged PQ into a file, then NVDEC → scale_cuda → tonemap_cuda (D3 options) → h264_nvenc → null', () => {
    const enc = probeEncodeArgs('/s/hwaccel/probe.mkv').join(' ');
    expect(enc).toContain('-c:v hevc_nvenc -profile:v main10');
    expect(enc).toContain('-vf format=p010le,setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc:range=tv');
    expect(enc).toContain('-t 1 -i testsrc2=');
    expect(enc.endsWith('file:/s/hwaccel/probe.mkv')).toBe(true);
    const chain = probeChainArgs('/s/hwaccel/probe.mkv');
    expect(chain.join(' ')).toContain('-init_hw_device cuda=cu:0 -filter_hw_device cu -hwaccel cuda -hwaccel_output_format cuda -i file:/s/hwaccel/probe.mkv');
    expect(chain[chain.indexOf('-filter_complex') + 1]).toBe(`[0:0]${NVENC_TAG_PQ},scale_cuda=w=640:h=360:format=p010le,${NVENC_TONEMAP}[v]`);
    expect(chain.join(' ')).toContain('-c:v h264_nvenc -preset p5 -tune hq -profile:v high');
    expect(chain.slice(-3)).toEqual(['-f', 'null', '-']);
  });

  it('a failed step: failed with its cause, the chain not tried; re-checks at 1, 5, 15 min, then every 15', async () => {
    const { hw, ff, clock } = setup([{ code: 1, stderr: '[hevc_nvenc @ 0x1] Driver does not support the required nvenc API version.\n[vost#0:0/hevc_nvenc @ 0x2] Error while opening encoder\n' }]);
    // Encode passes, the chain fails: the host's Gyan build has no tonemap_cuda. The first line is the cause.
    const first = setup([{ code: 0 }, { code: 8, stderr: "[AVFilterGraph @ 0x1] No such filter: 'tonemap_cuda'\nError : Filter not found\n" }]);
    expect(await first.hw.start()).toEqual({
      backend: 'nvenc',
      state: 'failed',
      reason: "Verifica NVENC non riuscita: decodifica, tone-mapping e codifica H.264: [AVFilterGraph] No such filter: 'tonemap_cuda'",
    });
    // The encode step failing.
    const failed = await hw.start();
    expect(failed.state).toBe('failed');
    expect(failed.reason).toBe('Verifica NVENC non riuscita: codifica HEVC 10 bit di prova: [hevc_nvenc] Driver does not support the required nvenc API version.');
    expect(ff.spawned).toHaveLength(1);
    expect(clock.delays()).toEqual([HW_REPROBE_DELAYS_MS[0]]);
    const seen: number[] = [];
    for (const ms of [60_000, 300_000, 900_000, 900_000, 900_000]) {
      expect(clock.delays()).toEqual([ms]);
      seen.push(ms);
      clock.fire(ms);
      expect(hw.status().state).toBe('probing');
      await until(() => hw.status().state === 'failed');
    }
    expect(seen).toEqual([60_000, 300_000, 900_000, 900_000, 900_000]);
    expect(ff.spawned).toHaveLength(6);
  });

  it('a re-check that passes: ready, delays start again from 1 min after the next failure', async () => {
    const device = '[AVHWDeviceContext @ 0x1] cu->cuInit(0) failed -> CUDA_ERROR_NO_DEVICE: no CUDA-capable device is detected';
    const { hw, clock } = setup([{ code: 1, stderr: `Some first line\n${device}\n` }, { code: 1, stderr: `${device}\n` }, { code: 0 }, { code: 0 }, { code: 1, stderr: 'x\n' }]);
    // A device error wins over the first line; the context address goes, so the same failure reads the same.
    expect((await hw.start()).reason).toBe('Verifica NVENC non riuscita: codifica HEVC 10 bit di prova: [AVHWDeviceContext] cu->cuInit(0) failed -> CUDA_ERROR_NO_DEVICE: no CUDA-capable device is detected');
    clock.fire(60_000);
    await until(() => hw.status().state !== 'probing');
    expect(hw.status().state).toBe('failed');
    clock.fire(300_000);
    await until(() => hw.status().state !== 'probing');
    expect(hw.status()).toEqual({ backend: 'nvenc', state: 'ready', reason: null });
    expect(clock.delays()).toEqual([]);
    // A run loses the GPU: failed with its line, re-checked after 1 min.
    hw.lost('[h264_nvenc @ 0x1] [error] OpenEncodeSessionEx failed: out of memory (10)');
    expect(hw.status()).toEqual({ backend: 'nvenc', state: 'failed', reason: 'Errore della GPU durante una transcodifica: [h264_nvenc] [error] OpenEncodeSessionEx failed: out of memory (10)' });
    expect(clock.delays()).toEqual([60_000]);
    // Lost again while failed: nothing changes.
    hw.lost('other');
    expect(hw.status().reason).toContain('OpenEncodeSessionEx');
    expect(clock.delays()).toEqual([60_000]);
  });

  it('ffmpeg that cannot be spawned: failed with the spawn error', async () => {
    const { hw } = setup([{ error: 'ffmpeg not found: /nope/ffmpeg' }]);
    expect((await hw.start()).reason).toBe('Verifica NVENC non riuscita: codifica HEVC 10 bit di prova: ffmpeg not found: /nope/ffmpeg');
  });

  it('a step that hangs is killed at 30 s: failed, then re-checked', async () => {
    const { hw, ff, clock } = setup([{ code: 0 }, { hang: true }]);
    const settled = hw.start();
    await until(() => ff.spawned.length === 2);
    expect(clock.delays()).toEqual([HW_PROBE_TIMEOUT_MS]);
    clock.fire(HW_PROBE_TIMEOUT_MS);
    expect(await settled).toMatchObject({ state: 'failed', reason: 'Verifica NVENC non riuscita: nessuna risposta entro 30 s' });
    expect(ff.spawned[1]!.signals).toEqual(['SIGKILL']);
    expect(clock.delays()).toEqual([60_000]);
  });

  it('a step that ignores SIGKILL: given up 5 s after the kill, failed with the reason and re-checked, never stuck at probing', async () => {
    const { hw, ff, clock } = setup([{ code: 0 }, { stuck: true }]);
    const settled = hw.start();
    await until(() => ff.spawned.length === 2);
    clock.fire(HW_PROBE_TIMEOUT_MS);
    expect(ff.spawned[1]!.signals).toEqual(['SIGKILL']);
    expect(clock.delays()).toEqual([HW_KILL_DEADLINE_MS]);
    expect(hw.status().state).toBe('probing');
    clock.fire(HW_KILL_DEADLINE_MS);
    expect(await settled).toEqual({
      backend: 'nvenc',
      state: 'failed',
      reason: 'Verifica NVENC non riuscita: nessuna risposta entro 30 s, e ffmpeg non si è chiuso nemmeno forzato',
    });
    expect(clock.delays()).toEqual([60_000]);
  });

  it('stop with a check whose ffmpeg ignores SIGKILL: the shutdown waits at most the kill deadline', async () => {
    const { hw, ff, clock } = setup([{ stuck: true }]);
    const settled = hw.start();
    await until(() => ff.spawned.length === 1);
    let stopped = false;
    const stopping = hw.stop().then(() => (stopped = true));
    await flush();
    expect(stopped).toBe(false);
    // The check's own 30 s limit, and the kill deadline.
    expect(clock.delays()).toEqual([HW_PROBE_TIMEOUT_MS, HW_KILL_DEADLINE_MS]);
    clock.fire(HW_KILL_DEADLINE_MS);
    await stopping;
    await settled;
    expect(clock.delays()).toEqual([]);
  });

  it('NVDEC that cannot set up the clip: failed, the decoder setup line is the reason', async () => {
    const { hw } = setup([{ code: 0 }, { code: 1, stderr: 'Some first line\n[hevc @ 0x1] Failed setup for format cuda: hwaccel initialisation returned error.\n' }]);
    expect((await hw.start()).reason).toBe('Verifica NVENC non riuscita: decodifica, tone-mapping e codifica H.264: [hevc] Failed setup for format cuda: hwaccel initialisation returned error.');
  });

  it('lost() while a check runs is left to the check; start() twice runs one check', async () => {
    const { hw, ff } = setup([{ code: 0 }, { code: 0 }]);
    const a = hw.start();
    const b = hw.start();
    hw.lost('CUDA_ERROR_LAUNCH_FAILED');
    expect(hw.status().state).toBe('probing');
    expect(await a).toEqual(await b);
    expect(hw.status().state).toBe('ready');
    expect(ff.spawned).toHaveLength(2);
  });

  it('stop: the running check killed and left unrecorded, the pending re-check cancelled, nothing after', async () => {
    const hanging = setup([{ hang: true }]);
    const settled = hanging.hw.start();
    await until(() => hanging.ff.spawned.length === 1);
    await hanging.hw.stop();
    await settled;
    expect(hanging.ff.spawned[0]!.signals).toEqual(['SIGKILL']);
    expect(hanging.hw.status().state).toBe('probing');
    expect(hanging.clock.delays()).toEqual([]);
    expect(existsSync(hanging.dir)).toBe(false);

    const { hw, ff, clock } = setup([{ code: 1, stderr: 'cuInit\n' }]);
    await hw.start();
    expect(clock.delays()).toEqual([60_000]);
    await hw.stop();
    expect(clock.delays()).toEqual([]);
    expect(await hw.start()).toMatchObject({ state: 'failed' });
    hw.lost('x');
    expect(ff.spawned).toHaveLength(1);
  });

  it('the reason of a lost GPU is the device line, not the generic one after it', () => {
    expect(hwaccelLine('[h264_nvenc @ 0x1] [error] OpenEncodeSessionEx failed: out of memory (10)\n[vost#0:0/h264_nvenc @ 0x2] [error] Error while opening encoder\n')).toBe(
      '[h264_nvenc] [error] OpenEncodeSessionEx failed: out of memory (10)',
    );
    expect(hwaccelLine('a\nlast line\n')).toBe('last line');
    expect(hwaccelLine(`CUDA_ERROR_${'x'.repeat(400)}`)).toHaveLength(300);
  });
});

async function until(what: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await flush();
  }
}
