// DSH（DeepSeek Harness）适配器
// 会话库：~/.dsh/sessions/<workspace 编码>/<sessionId>/session.v4.jsonl.zstd（受 DSH_HOME 控制）
// 驱动：默认 ACP（dsh --profile acp，见 dsh-acp.js）；transport: "headless" 退回一次性 runner
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { decodeHead } from '../zstd.js';
import { killTree, collect } from './spawn-util.js';
import { acpRun } from './dsh-acp.js';

/** 会话目录名就是 CLI 认的 id（session-<uuid> 或旧格式 <uuid>） */
function parseSessionFile(file) {
  let { text } = decodeHead(file, 8);
  let parsed = parseLines(text);
  // 标题不在前 8 帧里就多解一点
  if (parsed.header && !parsed.title) {
    text = decodeHead(file, 60).text;
    parsed = parseLines(text);
  }
  return parsed;
}

function parseLines(text) {
  const lines = text.split('\n').filter(Boolean);
  let header = null;
  let title = null;
  for (const line of lines) {
    if (line[0] !== '{') continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (!header && o.type === 'session') header = o;
    if (!title && o.type === 'agent/inbox/spliced') {
      const ins = o?.data?.inserted;
      const t = ins?.[0]?.content?.find?.((b) => b && b.type === 'text')?.text;
      if (t && String(t).trim()) title = String(t).trim();
    }
    if (header && title) break;
  }
  return { header, title };
}

export default {
  id: 'dsh',
  label: 'DeepSeek Harness',

  async list(cfg) {
    const root = cfg.sessionsDir;
    if (!fs.existsSync(root)) return [];
    const out = [];
    for (const ws of fs.readdirSync(root)) {
      const wsDir = path.join(root, ws);
      if (!fs.statSync(wsDir).isDirectory()) continue;
      for (const sid of fs.readdirSync(wsDir)) {
        const sdir = path.join(wsDir, sid);
        let st;
        try {
          st = fs.statSync(sdir);
        } catch {
          continue;
        }
        if (!st.isDirectory()) continue;
        const file = path.join(sdir, 'session.v4.jsonl.zstd');
        if (!fs.existsSync(file)) continue;
        let fmtime = st.mtimeMs;
        try {
          fmtime = fs.statSync(file).mtimeMs; // 目录 mtime 不随 append 变，用日志文件本身
        } catch {
          /* 用目录时间兜底 */
        }
        let meta = { header: null, title: null };
        try {
          meta = parseSessionFile(file);
        } catch {
          /* 坏文件降级 */
        }
        const h = meta.header;
        // 读不到会话头（空壳/坏文件）或子代理会话都不进列表
        if (!h || !h.cwd) continue;
        if (h.origin === 'subagent' || (h.delegationDepth ?? 0) > 0) continue;
        out.push({
          harness: 'dsh',
          id: sid,
          cwd: h?.cwd || null,
          title: meta.title || '(无标题)',
          mtime: fmtime,
          workspace: ws,
          // 桌面版/TUI 建的会话带 agentPreset，headless runner 拒绝续接
          preset: h.agentPreset || null,
        });
      }
    }
    out.sort((a, b) => b.mtime - a.mtime);
    return out;
  },

  newId() {
    return null; // dsh 的 id 由 --json 首行的 session 事件给出
  },

  /** 这个会话能不能被驱动。ACP 能带 preset，headless 不能。 */
  async checkAdoptable(cfg, sessionId) {
    const root = cfg.sessionsDir;
    if (!fs.existsSync(root)) return { ok: false, reason: '会话目录不存在' };
    for (const ws of fs.readdirSync(root)) {
      const file = path.join(root, ws, sessionId, 'session.v4.jsonl.zstd');
      if (!fs.existsSync(file)) continue;
      let parsed;
      try {
        parsed = parseSessionFile(file);
      } catch {
        return { ok: false, reason: '会话文件读不动' };
      }
      const h = parsed.header;
      if (!h) return { ok: false, reason: '读不到会话头' };
      // preset 只有 headless runner 组不出来；ACP 是完整 composition
      if (h.agentPreset && (cfg.transport || 'acp') === 'headless') {
        return { ok: false, reason: `agent preset "${h.agentPreset}"（headless 传输组不出来，改用 acp）` };
      }
      if (h.origin === 'subagent' || h.parentSession) return { ok: false, reason: '子代理或分叉会话' };
      if (!h.cwd) return { ok: false, reason: '会话没记录工作目录' };
      return { ok: true, cwd: h.cwd };
    }
    return { ok: false, reason: '找不到会话文件' };
  },

  async run(cfg, opts) {
    // 默认走 ACP；`transport: "headless"` 可退回一次性 runner
    if ((cfg.transport || 'acp') === 'acp') return acpRun(cfg, opts);
    return headlessRun(cfg, opts);
  },
};

async function headlessRun(cfg, { sessionId, cwd, text, fresh, signal }) {
    const args = ['--profile', cfg.profile || 'headless', '--json'];
    if (!fresh) args.push('--session-id', sessionId);
    if (Array.isArray(cfg.extraArgs)) args.push(...cfg.extraArgs);
    args.push(text);

    const child = spawn(cfg.nodePath || process.execPath, [cfg.binJs, ...args], {
      cwd: cwd || cfg.defaultCwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (signal) signal.addEventListener('abort', () => killTree(child.pid), { once: true });
    const { stdout, stderr, code } = await collect(child);

    let newSessionId = null;
    let newCwd = null;
    let finalText = '';
    let lastText = '';
    for (const line of stdout.split('\n')) {
      if (!line || line[0] !== '{') continue;
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        continue;
      }
      if (o.type === 'session') {
        newSessionId = o.sessionId || newSessionId;
        newCwd = o.cwd || newCwd;
      } else if (o.type === 'final') {
        finalText = o.text ?? finalText;
      } else if (o.type === 'text') {
        lastText = o.text ?? lastText;
      }
    }
    return { text: (finalText || lastText).trim(), stderr: stderr.trim(), code, sessionId: newSessionId, cwd: newCwd };
}
