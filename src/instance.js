// 单实例：同一个 data 目录只允许跑一个接线员。
// 否则两个进程同时连 OneBot，同一条消息会回两遍、绑定还各算各的。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DATA_DIR } from './config.js';

const PID_FILE = path.join(DATA_DIR, 'relay.pid');

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM'; // 进程存在但没权限探测
  }
}

// 重启后 PID 可能被别的程序占用，所以在“活着”之后再看一眼是不是 node.exe
function isNodeProcess(pid) {
  try {
    const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    return /node\.exe/i.test(out);
  } catch {
    return false;
  }
}

export function acquireInstance() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(PID_FILE)) {
    let pid = 0;
    try {
      pid = parseInt(fs.readFileSync(PID_FILE, 'utf8').trim(), 10);
    } catch {
      /* ignore */
    }
    if (pid && pid !== process.pid && alive(pid) && isNodeProcess(pid)) return { ok: false, pid };
  }

  fs.writeFileSync(PID_FILE, String(process.pid), 'utf8');

  const release = () => {
    try {
      const cur = parseInt(fs.readFileSync(PID_FILE, 'utf8').trim(), 10);
      if (cur === process.pid) fs.unlinkSync(PID_FILE);
    } catch {
      /* ignore */
    }
  };
  // 信号处理统一交给 index.js（先收子进程/连接，再退出），这里只负责 PID 文件
  process.on('exit', release);
  return { ok: true };
}
