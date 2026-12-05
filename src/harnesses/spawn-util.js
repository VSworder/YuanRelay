// spawn 小工具：收集输出、杀进程树。
import { spawn } from 'node:child_process';

export function collect(child, limitBytes = 8 * 1024 * 1024, timeoutMs = 0) {
  return new Promise((resolve) => {
    const out = [];
    const err = [];
    let outLen = 0;
    let settled = false;
    let timer = null;
    const done = (r) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(r);
    };
    child.stdout?.on('data', (b) => {
      if (outLen < limitBytes) {
        out.push(b);
        outLen += b.length;
      }
    });
    child.stderr?.on('data', (b) => err.push(b));
    child.on('error', (e) => done({ stdout: '', stderr: String(e.message || e), code: -1 }));
    child.on('close', (code) =>
      done({ stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), code }),
    );
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        try {
          killTree(child.pid);
        } catch {}
        done({ stdout: Buffer.concat(out).toString('utf8'), stderr: 'timeout', code: -1, timedOut: true });
      }, timeoutMs);
      if (timer.unref) timer.unref();
    }
  });
}

export function killTree(pid) {
  if (!pid) return;
  try {
    spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
  } catch {
    /* ignore */
  }
}
