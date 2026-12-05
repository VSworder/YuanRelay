// 多通道适配器共享工具（0 第三方依赖）
// 提供：围栏感知 Markdown 分段、白名单校验、通道 peerId 判定、NO_PROXY 本地/直连保护、附件下载与 MIME 映射
import fs from 'node:fs';
import path from 'node:path';

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024; // 25 MB

const DIRECT_NO_PROXY = [
  '127.0.0.1',
  'localhost',
  '::1',
  'open.feishu.cn',
  'open.larksuite.com',
  'api.deepseek.com',
];

/**
 * 确保本地回环、飞书长连接与 DeepSeek API 始终直连，不被系统/环境变量代理劫持。
 * 同时为 Node 24+ 内置 fetch/WebSocket 保留代理环境（若用户已设 HTTPS_PROXY/HTTP_PROXY）。
 */
export function ensureNoProxy() {
  const existing = String(process.env.NO_PROXY || process.env.no_proxy || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const low = new Set(existing.map((s) => s.toLowerCase()));
  for (const host of DIRECT_NO_PROXY) {
    if (!low.has(host)) {
      existing.push(host);
      low.add(host);
    }
  }
  const merged = existing.join(',');
  process.env.NO_PROXY = merged;
  process.env.no_proxy = merged;
}

export function isAllowed(id, list) {
  if (!Array.isArray(list) || !list.length) return false;
  const s = String(id ?? '').trim();
  if (!s) return false;
  return list.includes('*') || list.map(String).includes(s);
}

/** 识别所有通道的群聊/频道 peerId（用于 agy 私聊专属合规保护等） */
export function isGroupPeer(peerId) {
  const s = String(peerId || '');
  return s.startsWith('qq:g:') || s.startsWith('tg:g:') || s.startsWith('dc:c:') || s.startsWith('fs:g:');
}

/** 识别所有通道的私聊 peerId（用于定时待办/回访/余额提醒投递） */
export function isPrivatePeer(peerId) {
  const s = String(peerId || '');
  return s.startsWith('qq:u:') || s.startsWith('tg:u:') || s.startsWith('dc:u:') || s.startsWith('fs:u:');
}

/** 把内部 peerId 翻译成人类/前台一眼看懂的消息来源通道标签 */
export function describeChannel(peerId) {
  const s = String(peerId || '');
  if (s.startsWith('qq:u:')) return 'QQ 私聊';
  if (s.startsWith('qq:g:')) return 'QQ 群聊';
  if (s.startsWith('fs:u:')) return '飞书私聊';
  if (s.startsWith('fs:g:')) return '飞书群聊';
  if (s.startsWith('dc:u:')) return 'Discord 私聊';
  if (s.startsWith('dc:c:')) return 'Discord 频道';
  if (s.startsWith('tg:u:')) return 'Telegram 私聊';
  if (s.startsWith('tg:g:')) return 'Telegram 群聊';
  if (s === 'console') return '本地控制台';
  return s || '未知通道';
}

/**
 * 代码块围栏感知的智能分段器：
 * 优先按段落(\n\n) / 换行(\n)切分；若切点落在 ```lang 代码块内部，
 * 自动在当前段尾闭合 ``` 并在下一段开头重新打开 ```lang，防止 Discord/Telegram/飞书代码排版炸裂。
 */
export function splitMarkdownChunks(raw, maxLen = 1850) {
  const s = String(raw ?? '');
  const limit = Math.max(200, Number(maxLen) || 1850);
  if (s.length <= limit) return [s];

  const chunks = [];
  let rest = s;
  let openFence = null; // 当前延续到下一段的代码块围栏头，例如 "```js"

  while (rest.length > 0) {
    const prefix = openFence ? `${openFence}\n` : '';
    // 留出闭合 "\n```" 的余量
    const budget = Math.max(80, limit - prefix.length - 8);
    if (rest.length <= budget) {
      chunks.push(prefix + rest);
      break;
    }

    let cut = rest.lastIndexOf('\n\n', budget);
    if (cut < budget * 0.35) cut = rest.lastIndexOf('\n', budget);
    if (cut < budget * 0.2) cut = budget;

    const slice = rest.slice(0, cut).trimEnd();
    rest = rest.slice(cut).replace(/^\n+/, '');

    // 追踪本段内 ``` 围栏的开闭状态
    let fence = openFence;
    for (const line of slice.split('\n')) {
      const m = line.match(/^(\s*)(`{3,})(.*)$/);
      if (m) {
        if (!fence) fence = m[2] + m[3].trim();
        else fence = null;
      }
    }

    if (fence) {
      chunks.push(`${prefix}${slice}\n\`\`\``);
      openFence = fence;
    } else {
      chunks.push(prefix + slice);
      openFence = null;
    }
  }

  return chunks.length ? chunks : [''];
}

const MIME_MAP = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.zip': 'application/zip',
};

export function guessMime(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}

export function readFileAsBlob(absPath) {
  const buf = fs.readFileSync(absPath);
  if (buf.length > MAX_ATTACHMENT_BYTES) {
    throw new Error(`文件过大（${(buf.length / 1048576).toFixed(1)} MB > 25 MB 上限）`);
  }
  return { buf, blob: new Blob([buf], { type: guessMime(absPath) }) };
}

export async function downloadToBuffer(url, headers = {}, maxBytes = MAX_ATTACHMENT_BYTES, timeoutMs = 20000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers, signal: ac.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const cl = Number(res.headers.get('content-length') || 0);
    if (cl > maxBytes) throw new Error(`超过 ${(maxBytes / 1048576).toFixed(0)} MB 上限`);
    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) throw new Error(`超过 ${(maxBytes / 1048576).toFixed(0)} MB 上限`);
    return Buffer.from(ab);
  } finally {
    clearTimeout(timer);
  }
}
