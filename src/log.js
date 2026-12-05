// 简单日志：控制台 + data/relay.log；超过 5MB 自动切一份 relay.log.1。
import fs from 'node:fs';
import { LOG_PATH } from './config.js';
import { ts } from './util.js';

const MAX_BYTES = 5 * 1024 * 1024;
let lastCheck = 0;

function rotateIfNeeded() {
  const now = Date.now();
  if (now - lastCheck < 60000) return;
  lastCheck = now;
  try {
    const st = fs.statSync(LOG_PATH);
    if (st.size <= MAX_BYTES) return;
    try {
      fs.rmSync(`${LOG_PATH}.1`, { force: true });
    } catch {}
    fs.renameSync(LOG_PATH, `${LOG_PATH}.1`);
  } catch {
    /* 文件不存在或切分失败都不影响继续写 */
  }
}

export function log(...args) {
  rotateIfNeeded();
  const line = `[${ts()}] ${args
    .map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
    .join(' ')}`;
  console.log(line);
  try {
    fs.appendFileSync(LOG_PATH, line + '\n', 'utf8');
  } catch {
    /* ignore */
  }
}
