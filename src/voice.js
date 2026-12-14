// 系统回执。模型生成的回复保持原文。
import { tr, isEnglish } from './i18n.js';

let lastAck;
export function say(kind, vars = {}) {
  let key = 'voice_' + kind;
  if (kind === 'ack') {
    if (lastAck === undefined) lastAck = Math.random() < 0.5;
    lastAck = !lastAck;
    if (lastAck) key += 'Alt';
  }
  return tr(key, vars);
}

export function fmtDur(sec) {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (isEnglish()) return m ? (r ? `${m}m ${r}s` : `${m}m`) : `${s}s`;
  if (s < 60) return `${s} 秒`;
  return r ? `${m} 分 ${r} 秒` : `${m} 分钟`;
}
