// DSH 会话文件是多帧 zstd（每次写入一帧）。Node 的 zstdDecompressSync
// 只解第一帧，直接解会把真实会话误判成空壳。
// 多帧 zstd 解压：用于读取 DSH（DeepSeek Harness）会话日志。
// 这里内联一份，避免运行时依赖桌面文件。
//
// RFC 8878 帧结构：
//   Magic(4) FrameHeader(2..14) Blocks... [ContentChecksum(4)]
import fs from 'node:fs';
import zlib from 'node:zlib';

const MAGIC = 0xfd2fb528;

function splitFrames(buf) {
  const spans = [];
  let p = 0;
  while (p + 4 <= buf.length) {
    if (buf.readUInt32LE(p) !== MAGIC) break;
    const fhd = buf[p + 4];
    const fcsFlag = (fhd >> 6) & 3;
    const singleSegment = (fhd >> 5) & 1;
    const checksum = (fhd >> 2) & 1;
    const didFlag = fhd & 3;
    let q = p + 5;
    if (!singleSegment) q += 1;
    q += [0, 1, 2, 4][didFlag];
    if (fcsFlag === 0) q += singleSegment ? 1 : 0;
    else q += [0, 2, 4, 8][fcsFlag];
    for (;;) {
      if (q + 3 > buf.length) return spans;
      const bh = buf.readUIntLE(q, 3);
      const last = bh & 1;
      const btype = (bh >> 1) & 3;
      const bsize = bh >> 3;
      q += 3;
      if (btype === 1) q += 1;
      else q += bsize;
      if (last) break;
    }
    if (checksum) q += 4;
    if (q > buf.length) return spans;
    spans.push({ start: p, size: q - p });
    p = q;
  }
  return spans;
}

/**
 * 解码文件的前若干帧（列标题够用，不必解全文件）。
 * @returns {{text:string, frames:number, ok:number}}
 */
export function decodeHead(file, maxFrames = 8) {
  const buf = fs.readFileSync(file);
  const spans = splitFrames(buf).slice(0, maxFrames);
  const parts = [];
  let ok = 0;
  for (const s of spans) {
    try {
      parts.push(zlib.zstdDecompressSync(buf.subarray(s.start, s.start + s.size)));
      ok++;
    } catch {
      /* 容忍坏帧 */
    }
  }
  return { text: Buffer.concat(parts).toString('utf8'), frames: spans.length, ok };
}

/** 解码整个文件 */
export function decodeAll(file) {
  const buf = fs.readFileSync(file);
  const spans = splitFrames(buf);
  const parts = [];
  let ok = 0;
  for (const s of spans) {
    try {
      parts.push(zlib.zstdDecompressSync(buf.subarray(s.start, s.start + s.size)));
      ok++;
    } catch {
      /* ignore */
    }
  }
  return { text: Buffer.concat(parts).toString('utf8'), frames: spans.length, ok };
}
