// 小工具：时间、截断、路径、ANSI。
import { tr } from './i18n.js';

export function stripAnsi(s) {
  return String(s ?? '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

export function truncate(s, n) {
  s = String(s ?? '');
  if (s.length <= n) return s;
  return s.slice(0, n) + tr('truncated', { count: s.length });
}

/** 毫秒时间戳 -> "11-29 15:26"（当年省略年份） */
export function fmtTime(ms) {
  const d = new Date(ms);
  const p = (x) => String(x).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 只保留路径最后一段 */
export function shortPath(p) {
  if (!p) return '';
  const parts = String(p).split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] || p;
}

/** 会话 id 的短显示 */
export function shortId(id) {
  const s = String(id || '');
  const bare = s.replace(/^session-/, '');
  return bare.slice(0, 8);
}

export function oneLine(s, n = 60) {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function ts() {
  const d = new Date();
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
