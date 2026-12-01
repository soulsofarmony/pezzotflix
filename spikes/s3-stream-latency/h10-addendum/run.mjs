// Usage: node run.mjs <name> <json opts>  → /tmp/out/<name>.mp4 + timing JSON on stdout
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
const [name, json] = process.argv.slice(2);
const o = JSON.parse(json);
const FF = '/usr/lib/jellyfin-ffmpeg/ffmpeg';
const kf = []; for (let t = o.kfFrom; t < o.kfFrom + o.dur + 8; t += 4) kf.push(t.toFixed(3));
const seek = o.ss > 0 ? ['-ss', String(o.ss)] : [];
let args;
if (o.mode === 'gpu') {
  const chain = [`scale_cuda=w=1920:h=1080:format=${o.tonemap ? 'p010le' : 'nv12'}`];
  if (o.tonemap) chain.push(`tonemap_cuda=tonemap=bt2390:tonemap_mode=${o.tmMode ?? 'itp'}:tradeoff=0:apply_dovi=${o.dovi ?? 0}:format=nv12:t=bt709:m=bt709:p=bt709:range=tv`);
  args = ['-init_hw_device', 'cuda=cu:0', '-filter_hw_device', 'cu', '-hwaccel', 'cuda', '-hwaccel_output_format', 'cuda', ...seek, '-t', String(o.dur), '-i', `file:${o.src}`,
    '-filter_complex', `[0:${o.v}]${chain.join(',')}[v]`, '-map', '[v]', ...(o.a !== undefined ? ['-map', `0:${o.a}`] : []),
    '-c:v', 'h264_nvenc', '-preset', 'p5', '-tune', 'hq', '-profile:v', 'high', '-level:v', '4.1', '-rc', 'vbr', '-cq', '23', '-b:v', '0', '-maxrate', '12000000', '-bufsize', '24000000',
    '-bf', '3', '-b_ref_mode', 'middle', '-rc-lookahead', '0', '-spatial_aq', '1', '-g', '250', '-multipass', 'disabled'];
} else {
  args = [...seek, '-t', String(o.dur), '-i', `file:${o.src}`, '-filter_complex',
    `[0:${o.v}]scale=w=1920:h=1080:flags=bilinear,zscale=tin=smpte2084:min=bt2020nc:pin=bt2020:rin=tv:t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p[v]`,
    '-map', '[v]', ...(o.a !== undefined ? ['-map', `0:${o.a}`] : []), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-maxrate', '12000000', '-bufsize', '24000000'];
}
args = ['-nostdin', '-hide_banner', '-loglevel', 'error', ...args,
  '-force_key_frames', kf.join(','), '-forced-idr', '1', '-enc_time_base:v', 'filter', '-fps_mode:v', 'passthrough',
  ...(o.tonemap || o.mode === 'cpu' ? ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv'] : []),
  ...(o.a !== undefined ? ['-c:a', 'aac', '-ac', '2', '-b:a', '192k'] : []),
  '-copyts', '-start_at_zero', '-avoid_negative_ts', 'disabled', '-output_ts_offset', '10', '-map_metadata', '-1', '-map_chapters', '-1', '-sn', '-dn', '-fflags', '+bitexact',
  '-f', 'mp4', '-movflags', '+frag_keyframe+delay_moov+default_base_moof+frag_discont+negative_cts_offsets', 'pipe:1'];
const t0 = Date.now();
const ch = spawn(FF, args);
const out = createWriteStream(`/tmp/out/${name}.mp4`);
let buf = Buffer.alloc(0), pos = 0, firstMoov = null, moofs = [], err = '';
ch.stderr.on('data', (d) => (err += d));
ch.stdout.on('data', (d) => {
  out.write(d); buf = Buffer.concat([buf, d]);
  while (buf.length - pos >= 8) {
    const size = buf.readUInt32BE(pos), type = buf.toString('latin1', pos + 4, pos + 8);
    if (type === 'moov' && firstMoov === null) firstMoov = Date.now() - t0;
    if (type === 'moof') moofs.push(Date.now() - t0);
    if (buf.length - pos < size) break;
    pos += size; if (pos > 1 << 20) { buf = buf.subarray(pos); pos = 0; }
  }
});
ch.on('close', (code) => { out.end(); const wall = Date.now() - t0; console.log(JSON.stringify({ name, code, wallMs: wall, x: +(o.dur * 1000 / wall).toFixed(2), initMs: firstMoov, firstMoofMs: moofs[0] ?? null, moofs: moofs.length, err: err.slice(-300) })); });
