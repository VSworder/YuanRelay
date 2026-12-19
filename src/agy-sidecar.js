// Launch only as an Antigravity App Sidecar. No shell or .bat for user content.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { DATA_DIR, CONFIG_PATH } from './config.js';
import { allowedDesktop, checkText, snapshot, sign, verified } from './agy-desktop.js';
import { desktopWorkspace } from './harnesses/agy.js';

function exchange(port, token, action) {
  const nonce = Date.now() + '-' + randomUUID();
  const input = nonce + '/' + action;
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1', port, path: '/agy-desktop', method: 'POST', agent: false,
      headers: { 'x-yuan-nonce': nonce, 'x-yuan-action': action, 'x-yuan-proof': sign(token, input) },
    }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('error', reject);
      res.on('data', chunk => {
        raw += chunk;
        if (raw.length > 200000) req.destroy(new Error('oversized response'));
      });
      res.on('end', () => {
        try {
          if (res.statusCode !== 200) throw new Error('relay unavailable');
          const { payload, proof } = JSON.parse(raw);
          if (!verified(token, input + '\n' + payload, proof)) throw new Error('invalid proof');
          resolve(JSON.parse(payload));
        } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(3500, () => req.destroy(new Error('relay timeout')));
    req.end();
  });
}

export async function pollOnce(cfg, token, exe, invoke = promisify(execFile)) {
  const port = cfg.dispatch?.controlPort || 3101;
  const task = await exchange(port, token, 'claim');
  if (!task) return false;
  const { peerId, item, text, requestId, expires, size, step } = task;
  let state = 'rejected';
  try {
    checkText(text);
    if (!allowedDesktop(cfg.agy, peerId, item)) throw new Error('grant');
    const dir = await desktopWorkspace(cfg.agy, item.id);
    if (!dir || path.relative(dir, item.cwd)) throw new Error('workspace');
    const base = snapshot(cfg.agy, item.id);
    if (base.size !== size || base.step !== step || Date.now() >= expires) throw new Error('stale');
    if (!path.isAbsolute(exe) || !fs.statSync(exe).isFile()) throw new Error('missing agentapi');
    state = 'unknown';
    const { stdout } = await invoke(exe, ['agentapi', 'send-message', '--as-user', item.id, text],
      { shell: false, windowsHide: true, timeout: 15000, maxBuffer: 256 * 1024 });
    const receipt = JSON.parse(stdout)?.response?.sendMessage;
    if (receipt?.recipientId !== item.id) throw new Error('unexpected agentapi receipt');
    state = 'sent';
  } catch {
    // execFile errors include argv (private user text). Never log them.
    console.warn('[YuanRelay] desktop delivery ' + state);
  }
  await exchange(port, token, state + '/' + requestId);
  return true;
}

async function main() {
  const exe = path.join(process.env.LOCALAPPDATA, 'Programs', 'antigravity', 'resources', 'bin', 'language_server.exe');
  let offline = false;
  for (;;) {
    try {
      const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      if (cfg.agy?.enabled && cfg.agy.desktopRelay?.enabled === true) {
        const token = cfg.dispatch?.controlToken || fs.readFileSync(path.join(DATA_DIR, 'control-token'), 'utf8').trim();
        if (!token) throw new Error('no token');
        await pollOnce(cfg, token, exe);
        if (offline) console.info('[YuanRelay] connected');
        offline = false;
      }
    } catch {
      if (!offline) console.warn('[YuanRelay] check Relay, config and authentication');
      offline = true;
    }
    await sleep(offline ? 2500 : 1000);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
