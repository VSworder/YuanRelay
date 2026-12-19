// DSH 的 ACP 传输：`dsh --profile acp` 走标准 Agent Client Protocol（stdio JSON-RPC）。
// 相比 headless 的好处：它是完整 composition，能 resume 桌面版/TUI 建的会话
// （那些会话带 agentPreset，headless 的一次性 runner 会直接拒绝）。
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { killTree } from './spawn-util.js';

const PROTOCOL_VERSION = 1;

export async function acpRun(cfg, { sessionId, cwd, text, fresh, signal, onActivity }) {
  const node = cfg.nodePath || process.execPath;
  const profile = cfg.acpProfile || 'acp';
  const workdir = cwd || cfg.defaultCwd;
  const permission = cfg.acpPermission ?? 'deny';

  const child = spawn(node, [cfg.binJs, '--profile', profile], {
    cwd: workdir,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const rl = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  const chunks = [];
  let nextId = 0;
  let stderr = '';

  const write = (obj) => {
    try {
      if (child.stdin.writable && !child.stdin.destroyed) child.stdin.write(JSON.stringify(obj) + '\n');
    } catch (e) {
      stderr += `\nwrite failed: ${e.message}`;
    }
  };

  function settle(msg) {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(`ACP ${msg.error.code}: ${msg.error.message}`));
    else p.resolve(msg.result);
  }

  function answerPermission(msg) {
    const options = msg.params?.options;
    const kind = permission === 'deny' ? 'reject_once' : permission === 'allow' ? 'allow_once' : null;
    let outcome = { outcome: 'cancelled' };
    // Never substitute a persistent grant, the opposite choice or the first item.
    if (kind && !signal?.aborted && Array.isArray(options)) {
      const matches = options.filter(o => o?.kind === kind);
      const id = matches[0]?.optionId;
      if (matches.length === 1 && typeof id === 'string' && id.trim() &&
          options.filter(o => o?.optionId === id).length === 1) {
        outcome = { outcome: 'selected', optionId: id };
      }
    }
    if (outcome.outcome === 'cancelled') stderr += '\nDSH ACP permission cancelled: no unambiguous one-time decision or run aborted.';
    write({ jsonrpc: '2.0', id: msg.id, result: { outcome } });
  }

  rl.on('line', (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.method === 'session/request_permission') return answerPermission(msg);
    if (msg.method === 'session/update') {
      const u = msg.params?.update;
      if (u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') chunks.push(u.content.text);
      else if (
        typeof onActivity === 'function' &&
        (u?.sessionUpdate === 'tool_call' || u?.sessionUpdate === 'tool_call_update')
      ) {
        const label = String(u.title || u.toolName || u.kind || '').replace(/\s+/g, ' ').trim();
        if (label) {
          try {
            onActivity(label.slice(0, 48));
          } catch {}
        }
      }
      return;
    }
    if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) settle(msg);
  });

  child.stderr.on('data', (b) => {
    stderr += b.toString();
    if (stderr.length > 20000) stderr = stderr.slice(-20000);
  });

  // 子进程/管道出错必须接住：一次 EPIPE 或 spawn 失败不能把整个 relay 带下去
  child.on('error', (e) => {
    stderr += `\nchild error: ${e.message}`;
    for (const p of pending.values()) p.reject(e);
    pending.clear();
  });
  child.stdin.on('error', (e) => {
    stderr += `\nstdin error: ${e.message}`;
  });
  child.stdout.on('error', () => {});
  child.stderr.on('error', () => {});
  rl.on('error', () => {});

  const closed = new Promise((resolve) => child.on('close', resolve));
  child.on('close', () => {
    const err = new Error('acp server closed');
    for (const p of pending.values()) p.reject(err);
    pending.clear();
    rl.close();
  });

  const onAbort = () => {
    if (!sessionId) return killTree(child.pid);
    // 先请它取消本轮，再兜底杀进程
    write({ jsonrpc: '2.0', id: ++nextId, method: 'session/cancel', params: { sessionId } });
    setTimeout(() => killTree(child.pid), 3000);
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      write({ jsonrpc: '2.0', id, method, params });
    });

  try {
    await call('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
      clientInfo: { name: 'online-router', version: '0.1.0' },
    });

    let sid = sessionId;
    if (fresh) {
      const made = await call('session/new', { cwd: workdir, mcpServers: [] });
      sid = made.sessionId;
    } else {
      await call('session/resume', { sessionId: sid, cwd: workdir, mcpServers: [] });
    }

    const result = await call('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text }] });
    const out = chunks.join('').trim();
    return {
      text: out,
      stderr: stderr.trim(),
      code: result?.stopReason === 'refusal' ? 1 : 0,
      sessionId: sid,
      cwd: workdir,
    };
  } catch (e) {
    return { text: '', stderr: (stderr + '\n' + e.message).trim(), code: 1, sessionId: null, cwd: workdir };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try {
      child.stdin.end();
    } catch {}
    killTree(child.pid);
    await Promise.race([closed, new Promise((r) => setTimeout(r, 2000))]);
  }
}
