// Rewrites an MKV written by ffmpeg into a badly interleaved one, as some real files are (Blow-Up, 2026-12-02):
// the audio blocks of a zone are stored together at the end of the zone, after the video of the same time, so
// a reader in file order gets them up to the zone's length late. ffmpeg's muxer always interleaves by
// timestamp, hence this writer. Timestamps, codec data and track headers stay as they are; the clusters and
// the Cues are rebuilt (one cluster per video keyframe, a new one when a block's offset leaves int16).
import { ID, readElementHeader } from '../../src/modules/delivery/ebml.ts';

const SIMPLE_BLOCK = 0xa3;
const BLOCK_GROUP = 0xa0;
const BLOCK = 0xa1;
const REFERENCE_BLOCK = 0xfb;
const CLUSTER_TIMECODE = 0xe7;

interface Block {
  track: number;
  /** Absolute timestamp, ms (TimestampScale 1 ms, as ffmpeg writes it). */
  tc: number;
  key: boolean;
  /** The whole SimpleBlock or BlockGroup element. */
  raw: Buffer;
  /** Offset in raw of the block's int16 relative timestamp. */
  tcAt: number;
}

interface El {
  id: number;
  headerStart: number;
  start: number;
  end: number;
}

function* children(buf: Buffer, start: number, end: number): Generator<El> {
  let off = start;
  while (off < end) {
    const h = readElementHeader(buf, off);
    if (!h) throw new Error(`truncated element at ${off}`);
    const s = off + h.headerLen;
    const e = h.size < 0 ? end : s + h.size;
    yield { id: h.id, headerStart: off, start: s, end: e };
    off = e;
  }
}

const uintOf = (buf: Buffer, el: El): number => {
  let v = 0;
  for (let i = el.start; i < el.end; i++) v = v * 256 + buf[i]!;
  return v;
};

const idBytes = (id: number): Buffer => {
  const b: number[] = [];
  for (let v = id; v > 0; v = Math.floor(v / 256)) b.unshift(v % 256);
  return Buffer.from(b);
};

const sizeBytes = (n: number): Buffer => {
  for (let len = 1; len <= 8; len++) {
    if (n >= 2 ** (7 * len) - 1) continue;
    const b = Buffer.alloc(len);
    let v = n;
    for (let i = len - 1; i >= 0; i--, v = Math.floor(v / 256)) b[i] = v % 256;
    b[0]! |= 0x80 >> (len - 1);
    return b;
  }
  throw new Error(`size ${n} too large`);
};

const el = (id: number, ...payload: Buffer[]): Buffer => {
  const body = Buffer.concat(payload);
  return Buffer.concat([idBytes(id), sizeBytes(body.length), body]);
};

/** Unsigned integer element, on 8 bytes when fixed (positions computed before their values are known). */
const uint = (id: number, v: number, fixed = false): Buffer => {
  const b: number[] = [];
  for (let x = v; x > 0; x = Math.floor(x / 256)) b.unshift(x % 256);
  while (fixed ? b.length < 8 : b.length < 1) b.unshift(0);
  return el(id, Buffer.from(b));
};

/** The block's track number (1-byte vint), timestamp offset and keyframe flag, from a Block/SimpleBlock payload. */
function blockHead(buf: Buffer, payload: number): { track: number; rel: number } {
  const t = buf[payload]!;
  if ((t & 0x80) === 0) throw new Error('track numbers above 127 are not supported');
  return { track: t & 0x7f, rel: buf.readInt16BE(payload + 1) };
}

export interface InterleaveZone {
  /** Audio blocks with fromMs ≤ timestamp < toMs are stored just before the video block at toMs. */
  fromMs: number;
  toMs: number;
}

/** The badly interleaved copy of an MKV with one video and one audio track. */
export function interleaveBadly(mkv: Buffer, zone: InterleaveZone): Buffer {
  const top = [...children(mkv, 0, mkv.length)];
  const ebml = top.find((e) => e.id === ID.EBML)!;
  const segment = top.find((e) => e.id === ID.Segment)!;
  let info: Buffer | null = null;
  let tracks: Buffer | null = null;
  const trackType = new Map<number, number>();
  const blocks: Block[] = [];
  for (const c of children(mkv, segment.start, segment.end)) {
    if (c.id === ID.Info) info = mkv.subarray(c.headerStart, c.end);
    if (c.id === ID.Tracks) {
      tracks = mkv.subarray(c.headerStart, c.end);
      for (const entry of children(mkv, c.start, c.end)) {
        if (entry.id !== ID.TrackEntry) continue;
        let num = 0;
        let type = 0;
        for (const f of children(mkv, entry.start, entry.end)) {
          if (f.id === ID.TrackNumber) num = uintOf(mkv, f);
          if (f.id === ID.TrackType) type = uintOf(mkv, f);
        }
        trackType.set(num, type);
      }
    }
    if (c.id !== ID.Cluster) continue;
    let clusterTc = 0;
    for (const b of children(mkv, c.start, c.end)) {
      if (b.id === CLUSTER_TIMECODE) clusterTc = uintOf(mkv, b);
      const raw = Buffer.from(mkv.subarray(b.headerStart, b.end));
      if (b.id === SIMPLE_BLOCK) {
        const { track, rel } = blockHead(mkv, b.start);
        blocks.push({ track, tc: clusterTc + rel, key: (mkv[b.start + 3]! & 0x80) !== 0, raw, tcAt: b.start - b.headerStart + 1 });
      } else if (b.id === BLOCK_GROUP) {
        const parts = [...children(mkv, b.start, b.end)];
        const inner = parts.find((p) => p.id === BLOCK)!;
        const { track, rel } = blockHead(mkv, inner.start);
        blocks.push({ track, tc: clusterTc + rel, key: !parts.some((p) => p.id === REFERENCE_BLOCK), raw, tcAt: inner.start - b.headerStart + 1 });
      }
    }
  }
  if (!info || !tracks) throw new Error('no Info or Tracks');
  const isVideo = (b: Block) => trackType.get(b.track) === 1;
  const isAudio = (b: Block) => trackType.get(b.track) === 2;
  const videoTrack = [...trackType].find(([, t]) => t === 1)![0];

  // File order as ffmpeg wrote it (video in decode order: block timestamps are PTS), except the zone's audio,
  // held back and stored just before the first block at or after the end of the zone.
  const ordered: Block[] = [];
  let held: Block[] | null = [];
  for (const b of blocks) {
    if (held && isAudio(b) && b.tc >= zone.fromMs && b.tc < zone.toMs) {
      held.push(b);
      continue;
    }
    if (held && b.tc >= zone.toMs) {
      ordered.push(...held);
      held = null;
    }
    ordered.push(b);
  }
  if (held) ordered.push(...held);

  const clusters: { tc: number; blocks: Buffer[] }[] = [];
  const cuePoints: { tc: number; cluster: number }[] = [];
  for (const b of ordered) {
    let cur = clusters.at(-1);
    const rel = cur ? b.tc - cur.tc : 0;
    if (!cur || (isVideo(b) && b.key) || rel < -32_768 || rel > 32_767) {
      cur = { tc: b.tc, blocks: [] };
      clusters.push(cur);
      if (isVideo(b) && b.key) cuePoints.push({ tc: b.tc, cluster: clusters.length - 1 });
    }
    const raw = Buffer.from(b.raw);
    raw.writeInt16BE(b.tc - cur.tc, b.tcAt);
    cur.blocks.push(raw);
  }
  const clusterBytes = clusters.map((c) => el(ID.Cluster, uint(CLUSTER_TIMECODE, c.tc), ...c.blocks));

  // Positions are relative to the Segment payload; the SeekHead's are on 8 bytes, so its size is known first.
  const seekHead = (infoPos: number, tracksPos: number, cuesPos: number) =>
    el(
      ID.SeekHead,
      ...[
        [ID.Info, infoPos],
        [ID.Tracks, tracksPos],
        [ID.Cues, cuesPos],
      ].map(([id, pos]) => el(ID.Seek, el(ID.SeekID, idBytes(id!)), uint(ID.SeekPosition, pos!, true))),
    );
  const headLen = seekHead(0, 0, 0).length;
  const infoPos = headLen;
  const tracksPos = infoPos + info.length;
  const clusterPos: number[] = [];
  let pos = tracksPos + tracks.length;
  for (const c of clusterBytes) {
    clusterPos.push(pos);
    pos += c.length;
  }
  const cues = el(
    ID.Cues,
    ...cuePoints.map((p) => el(ID.CuePoint, uint(ID.CueTime, p.tc), el(ID.CueTrackPositions, uint(ID.CueTrack, videoTrack), uint(ID.CueClusterPosition, clusterPos[p.cluster]!)))),
  );
  const body = Buffer.concat([seekHead(infoPos, tracksPos, pos), info, tracks, ...clusterBytes, cues]);
  return Buffer.concat([mkv.subarray(ebml.headerStart, ebml.end), el(ID.Segment, body)]);
}

export interface PacketLag {
  /** Largest lag of an audio packet: the latest video timestamp stored before it minus its own, ms. */
  maxLagMs: number;
  /** Timestamp of the audio packet with that lag, ms. */
  atMs: number;
}

/** The lag of the audio in file order, from ffprobe's packets (stream index, pts_time, pos), as measured on the real file. */
export function audioLag(packets: { stream: number; ptsMs: number; pos: number }[], videoStream: number, audioStream: number): PacketLag {
  let latestVideo = Number.NEGATIVE_INFINITY;
  let worst: PacketLag = { maxLagMs: 0, atMs: 0 };
  for (const p of [...packets].sort((a, b) => a.pos - b.pos)) {
    if (p.stream === videoStream) latestVideo = Math.max(latestVideo, p.ptsMs);
    else if (p.stream === audioStream && latestVideo - p.ptsMs > worst.maxLagMs) worst = { maxLagMs: latestVideo - p.ptsMs, atMs: p.ptsMs };
  }
  return worst;
}
