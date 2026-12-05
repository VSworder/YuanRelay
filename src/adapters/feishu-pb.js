// 飞书 / Lark 长连接 pbbp2.Frame 极简零依赖 Protobuf 编解码器（支持 64 位 BigInt 与分片重组）
// 对应官方 proto3 定义：
// message Header { string key = 1; string value = 2; }
// message Frame {
//   uint64 SeqID = 1; uint64 LogID = 2; int32 service = 3; int32 method = 4;
//   repeated Header headers = 5; string payload_encoding = 6; string payload_type = 7;
//   bytes payload = 8; string LogIDNew = 9;
// }

function encodeVarint(val) {
  let n = typeof val === 'bigint' ? val : BigInt(val || 0);
  if (n < 0n) n = BigInt.asUintN(64, n);
  const bytes = [];
  while (n >= 0x80n) {
    bytes.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  bytes.push(Number(n));
  return Buffer.from(bytes);
}

function decodeVarint(buf, offset) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length) {
    const b = buf[pos++];
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return { value: result, next: pos };
    shift += 7n;
    if (shift > 64n) throw new Error('varint overflow');
  }
  throw new Error('truncated varint');
}

function encodeTag(fieldNum, wireType) {
  return encodeVarint((fieldNum << 3) | wireType);
}

function encodeBytesField(fieldNum, buf) {
  if (!buf || !buf.length) return Buffer.alloc(0);
  return Buffer.concat([encodeTag(fieldNum, 2), encodeVarint(buf.length), buf]);
}

function encodeStringField(fieldNum, str) {
  if (!str) return Buffer.alloc(0);
  return encodeBytesField(fieldNum, Buffer.from(String(str), 'utf8'));
}

function encodeHeader(h) {
  return Buffer.concat([
    encodeStringField(1, h.key || ''),
    encodeStringField(2, h.value || ''),
  ]);
}

function decodeHeader(buf) {
  let pos = 0;
  let key = '';
  let value = '';
  while (pos < buf.length) {
    const t = decodeVarint(buf, pos);
    pos = t.next;
    const field = Number(t.value >> 3n);
    const wt = Number(t.value & 7n);
    if (wt === 2) {
      const len = decodeVarint(buf, pos);
      pos = len.next;
      const end = pos + Number(len.value);
      const slice = buf.subarray(pos, end);
      pos = end;
      if (field === 1) key = slice.toString('utf8');
      else if (field === 2) value = slice.toString('utf8');
    } else if (wt === 0) {
      pos = decodeVarint(buf, pos).next;
    } else if (wt === 1) {
      pos += 8;
    } else if (wt === 5) {
      pos += 4;
    } else {
      break;
    }
  }
  return { key, value };
}

export function encodeFrame(frame) {
  const parts = [];
  const seq = BigInt(frame.seqid ?? 0);
  const logid = BigInt(frame.logid ?? 0);
  const service = Number(frame.service ?? 0);
  const method = Number(frame.method ?? 0);

  if (seq !== 0n) parts.push(encodeTag(1, 0), encodeVarint(seq));
  if (logid !== 0n) parts.push(encodeTag(2, 0), encodeVarint(logid));
  if (service !== 0) parts.push(encodeTag(3, 0), encodeVarint(service));
  if (method !== 0) parts.push(encodeTag(4, 0), encodeVarint(method));
  if (Array.isArray(frame.headers)) {
    for (const h of frame.headers) {
      const hb = encodeHeader(h);
      parts.push(encodeTag(5, 2), encodeVarint(hb.length), hb);
    }
  }
  if (frame.payloadEncoding) parts.push(encodeStringField(6, frame.payloadEncoding));
  if (frame.payloadType) parts.push(encodeStringField(7, frame.payloadType));
  if (frame.payload) {
    const pb = Buffer.isBuffer(frame.payload) ? frame.payload : Buffer.from(frame.payload);
    parts.push(encodeBytesField(8, pb));
  }
  if (frame.logidNew) parts.push(encodeStringField(9, frame.logidNew));
  return Buffer.concat(parts);
}

export function decodeFrame(raw) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  const out = {
    seqid: 0n,
    logid: 0n,
    service: 0,
    method: 0,
    headers: [],
    payloadEncoding: '',
    payloadType: '',
    payload: Buffer.alloc(0),
    logidNew: '',
  };
  let pos = 0;
  while (pos < buf.length) {
    const t = decodeVarint(buf, pos);
    pos = t.next;
    const field = Number(t.value >> 3n);
    const wt = Number(t.value & 7n);
    if (wt === 0) {
      const v = decodeVarint(buf, pos);
      pos = v.next;
      if (field === 1) out.seqid = v.value;
      else if (field === 2) out.logid = v.value;
      else if (field === 3) out.service = Number(BigInt.asIntN(32, v.value));
      else if (field === 4) out.method = Number(BigInt.asIntN(32, v.value));
      else if (field === 9) out.logidNew = v.value.toString();
    } else if (wt === 2) {
      const len = decodeVarint(buf, pos);
      pos = len.next;
      const end = pos + Number(len.value);
      const slice = buf.subarray(pos, end);
      pos = end;
      if (field === 5) out.headers.push(decodeHeader(slice));
      else if (field === 6) out.payloadEncoding = slice.toString('utf8');
      else if (field === 7) out.payloadType = slice.toString('utf8');
      else if (field === 8) out.payload = Buffer.from(slice);
      else if (field === 9) out.logidNew = slice.toString('utf8');
    } else if (wt === 1) {
      pos += 8;
    } else if (wt === 5) {
      pos += 4;
    } else {
      break;
    }
  }
  return out;
}

export function getHeader(frame, key) {
  if (!Array.isArray(frame?.headers)) return '';
  const hit = frame.headers.find((h) => h && h.key === key);
  return hit ? String(hit.value ?? '') : '';
}
