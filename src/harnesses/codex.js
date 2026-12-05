// Codex CLI（@openai/codex）适配器
// 会话库：~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl（受 CODEX_HOME 控制）+ ~/.codex/session_index.jsonl
// 驱动：codex exec --json ... -（新建）/ codex exec resume --json ... <id> -（续接），提示词经 stdin 传入
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { killTree, collect } from './spawn-util.js';

const HEAD_BYTES = 256 * 1024;
const SKIP_USER_PREFIXES = [
  '<environment_context>',
  '<AGENTS.md>',
  '<INSTRUCTIONS>',
  '<permissions',
  '<skills_instructions>',
  '<multi_agent_',
  '<user_instructions>',
];

export function resolveCodexHome(cfg) {
  if (cfg?.codexHome && String(cfg.codexHome).trim()) return path.resolve(String(cfg.codexHome).trim());
  if (cfg?.env?.CODEX_HOME && String(cfg.env.CODEX_HOME).trim()) return path.resolve(String(cfg.env.CODEX_HOME).trim());
  if (process.env.CODEX_HOME && process.env.CODEX_HOME.trim()) return path.resolve(process.env.CODEX_HOME.trim());
  return path.join(os.homedir(), '.codex');
}

export function resolveCodexSessionsDir(cfg) {
  if (cfg?.sessionsDir && String(cfg.sessionsDir).trim()) return path.resolve(String(cfg.sessionsDir).trim());
  return path.join(resolveCodexHome(cfg), 'sessions');
}

function readHeadUtf8(file, maxBytes = HEAD_BYTES) {
  const st = fs.statSync(file);
  const len = Math.min(st.size, maxBytes);
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, buf, 0, len, 0);
  } finally {
    fs.closeSync(fd);
  }
  return buf.toString('utf8');
}

function walkRolloutFiles(rootDir, maxDepth = 5) {
  const out = [];
  if (!rootDir || !fs.existsSync(rootDir)) return out;
  const walk = (dir, depth) => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile() && ent.name.startsWith('rollout-') && ent.name.endsWith('.jsonl')) {
        out.push(full);
      }
    }
  };
  walk(rootDir, 0);
  return out;
}

function loadSessionIndex(codexHome) {
  const map = new Map();
  const idxFile = path.join(codexHome, 'session_index.jsonl');
  if (!fs.existsSync(idxFile)) return map;
  try {
    const raw = fs.readFileSync(idxFile, 'utf8');
    for (const line of raw.split('\n')) {
      const t = line.trim();
      if (!t || t[0] !== '{') continue;
      let o;
      try {
        o = JSON.parse(t);
      } catch {
        continue;
      }
      const id = String(o.id || o.session_id || o.thread_id || '').trim();
      if (!id) continue;
      const title = String(o.thread_name || o.title || o.name || '').trim();
      const updatedAt = o.updated_at ? Date.parse(o.updated_at) : 0;
      map.set(id, { title, updatedAt: Number.isNaN(updatedAt) ? 0 : updatedAt });
    }
  } catch {
    /* ignore broken index */
  }
  return map;
}

function extractInputText(content) {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const b of content) {
    if (!b || typeof b !== 'object') continue;
    if ((b.type === 'input_text' || b.type === 'text') && typeof b.text === 'string' && b.text.trim()) {
      parts.push(b.text.trim());
    }
  }
  return parts.join('\n').trim();
}

function isBoilerplateUserPrompt(text) {
  const t = String(text || '').trim();
  if (!t) return true;
  return SKIP_USER_PREFIXES.some((p) => t.startsWith(p));
}

function parseRolloutHead(file) {
  const head = readHeadUtf8(file, HEAD_BYTES);
  let id = '';
  let cwd = null;
  let title = '';
  let isSubagent = false;
  for (const line of head.split('\n')) {
    const t = line.trim();
    if (!t || t[0] !== '{') continue;
    let o;
    try {
      o = JSON.parse(t);
    } catch {
      continue;
    }
    const pl = o.payload && typeof o.payload === 'object' ? o.payload : o;
    if (o.type === 'session_meta') {
      if (!id && typeof pl.id === 'string') id = pl.id.trim();
      if (!cwd && typeof pl.cwd === 'string' && pl.cwd.trim()) cwd = path.resolve(pl.cwd.trim());
      if (pl.source && typeof pl.source === 'object' && pl.source.subagent) isSubagent = true;
      if (pl.source === 'subagent' || pl.origin === 'subagent') isSubagent = true;
    } else if (!cwd && o.type === 'turn_context' && typeof pl.cwd === 'string' && pl.cwd.trim()) {
      cwd = path.resolve(pl.cwd.trim());
    } else if (!title && o.type === 'response_item' && pl.type === 'message' && pl.role === 'user') {
      const txt = extractInputText(pl.content);
      if (txt && !isBoilerplateUserPrompt(txt)) {
        const first = txt.split(/\r?\n/).find((l) => l.trim()) || txt;
        title = first.length > 80 ? `${first.slice(0, 80)}…` : first;
      }
    } else if (!title && o.type === 'event_msg' && pl.type === 'user_message' && typeof pl.message === 'string') {
      const txt = pl.message.trim();
      if (txt && !isBoilerplateUserPrompt(txt)) {
        const first = txt.split(/\r?\n/).find((l) => l.trim()) || txt;
        title = first.length > 80 ? `${first.slice(0, 80)}…` : first;
      }
    }
    if (id && cwd && title) break;
  }
  if (!id) {
    const base = path.basename(file, '.jsonl');
    const m = base.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
    if (m) id = m[1];
  }
  return { id, cwd, title, isSubagent };
}

export function findRolloutFile(cfg, sessionId) {
  if (!sessionId) return null;
  const target = String(sessionId).trim();
  if (!target) return null;
  const files = walkRolloutFiles(resolveCodexSessionsDir(cfg));
  // 优先文件名尾缀直接命中，避免扫描所有文件内容
  for (const f of files) {
    if (path.basename(f, '.jsonl').endsWith(`-${target}`) || path.basename(f, '.jsonl') === target) {
      return f;
    }
  }
  for (const f of files) {
    try {
      const meta = parseRolloutHead(f);
      if (meta.id === target) return f;
    } catch {
      /* ignore */
    }
  }
  return null;
}

function clip(s, max = 36) {
  const c = String(s || '').replace(/\s+/g, ' ').trim();
  return c.length > max ? `${c.slice(0, max)}…` : c;
}

function cleanShellCmd(raw) {
  let s = String(raw || '').trim();
  // 剥离 Windows Codex 外层 PowerShell/cmd 包装壳，让进度报直接显示真正执行的命令
  s = s.replace(/^["']?[A-Za-z]:\\[^"']*?(?:powershell|pwsh|cmd)\.exe["']?\s+(?:-[A-Za-z]+\s+)*?(?:-Command|\/c)\s+/i, '');
  return s.replace(/^["']|["']$/g, '').trim();
}

function fmtCodexActivity(item) {
  if (!item || typeof item !== 'object') return '';
  const t = String(item.type || '');
  if (t === 'command_execution') {
    const cmd = cleanShellCmd(item.command || item.cmd || '');
    return cmd ? `bash "${clip(cmd, 34)}"` : 'bash';
  }
  if (t === 'file_change') {
    const first = Array.isArray(item.changes) ? item.changes[0]?.path : item.path || '';
    return first ? `edit ${path.basename(String(first))}` : 'edit';
  }
  if (t === 'web_search') {
    return item.query ? `web_search "${clip(item.query, 30)}"` : 'web_search';
  }
  if (t === 'mcp_tool_call' || t === 'function_call' || t === 'tool_call') {
    const name = String(item.tool || item.name || 'tool').replace(/^mcp__[^_]+__/, '');
    const args = item.arguments || item.input;
    if (args && typeof args === 'object') {
      const fp = args.file_path || args.path || args.filePath;
      if (fp) return `${name} ${path.basename(String(fp))}`;
      const cmd = args.command || args.cmd;
      if (cmd) return `${name} "${clip(cmd, 30)}"`;
    }
    return name;
  }
  return '';
}

function spawnCodex(cfg, args, { cwd, env }) {
  const cmd = String(cfg.command || 'codex').trim();
  const prefixArgs = Array.isArray(cfg.commandArgs) ? cfg.commandArgs : [];
  const fullArgs = [...prefixArgs, ...args];
  const needsCmdWrapper =
    process.platform === 'win32' &&
    !prefixArgs.length &&
    (/\.(cmd|bat)$/i.test(cmd) || !/[\\/]/.test(cmd));
  if (needsCmdWrapper) {
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', cmd, ...fullArgs], {
      cwd,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  }
  return spawn(cmd, fullArgs, {
    cwd,
    env,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function extractItemText(item) {
  if (!item || typeof item !== 'object') return '';
  if (typeof item.text === 'string' && item.text.trim()) return item.text.trim();
  if (Array.isArray(item.content)) {
    return item.content
      .filter((b) => b && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n')
      .trim();
  }
  return '';
}

export default {
  id: 'codex',
  label: 'Codex CLI',

  async list(cfg) {
    const codexHome = resolveCodexHome(cfg);
    const root = resolveCodexSessionsDir(cfg);
    if (!fs.existsSync(root)) return [];
    const idxMap = loadSessionIndex(codexHome);
    const files = walkRolloutFiles(root);
    const out = [];
    for (const file of files) {
      let st;
      try {
        st = fs.statSync(file);
      } catch {
        continue;
      }
      if (!st.isFile() || st.size === 0) continue;
      let meta;
      try {
        meta = parseRolloutHead(file);
      } catch {
        continue;
      }
      if (!meta.id || !meta.cwd || meta.isSubagent) continue;
      const idx = idxMap.get(meta.id);
      const title = idx?.title || meta.title || '(Codex 会话)';
      const mtime = Math.max(st.mtimeMs || 0, idx?.updatedAt || 0);
      out.push({
        harness: 'codex',
        id: meta.id,
        cwd: meta.cwd,
        title,
        mtime,
        file,
      });
    }
    out.sort((a, b) => b.mtime - a.mtime);
    return out;
  },

  newId() {
    return null; // id 由 thread.started 事件给出
  },

  async run(cfg, { sessionId, cwd, text, fresh, signal, onActivity, model, effort }) {
    const workCwd = cwd || cfg.defaultCwd || process.cwd();
    const sandboxMode = String(cfg.sandboxMode || 'workspace-write').trim();
    const approvalPolicy = String(cfg.approvalPolicy || 'never').trim();

    const args = fresh
      ? [
          'exec',
          '--json',
          '--skip-git-repo-check',
          '--color',
          'never',
          '-C',
          workCwd,
          '-s',
          sandboxMode,
          '-c',
          `approval_policy=${approvalPolicy}`,
        ]
      : [
          'exec',
          'resume',
          '--json',
          '--skip-git-repo-check',
          '-c',
          `sandbox_mode=${sandboxMode}`,
          '-c',
          `approval_policy=${approvalPolicy}`,
        ];
    const effModel = (model && String(model).trim()) || (cfg.model && String(cfg.model).trim()) || '';
    if (effModel) args.push('-m', effModel);
    if (effort && /^(low|medium|high)$/i.test(String(effort).trim())) {
      args.push('-c', `model_reasoning_effort=${String(effort).trim().toLowerCase()}`);
    }
    if (Array.isArray(cfg.extraArgs)) args.push(...cfg.extraArgs);
    if (!fresh && sessionId) args.push(sessionId);
    args.push('-'); // 提示词走 stdin，规避 Windows 命令行长度与引号转义坑

    const env = { ...process.env, ...(cfg.env || {}) };
    if (cfg.codexHome && String(cfg.codexHome).trim()) env.CODEX_HOME = String(cfg.codexHome).trim();

    const child = spawnCodex(cfg, args, { cwd: workCwd, env });
    if (signal) signal.addEventListener('abort', () => killTree(child.pid), { once: true });

    try {
      child.stdin.end(String(text ?? ''));
    } catch {
      /* ignore broken pipe */
    }

    const streaming = typeof onActivity === 'function';
    let newSessionId = null;
    const agentMessages = [];
    let failMsg = '';
    let lastErrorEvent = '';
    let lineBuf = '';

    const handleEventLine = (rawLine) => {
      const line = rawLine.trim();
      if (!line || line[0] !== '{') return;
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        return;
      }
      if (o.type === 'thread.started') {
        const tid = o.thread_id || o.threadId || o.session_id;
        if (tid) newSessionId = String(tid);
      } else if (o.type === 'item.started' || o.type === 'item.completed') {
        const item = o.item;
        if (item && typeof item === 'object') {
          if (o.type === 'item.completed' && item.type === 'agent_message') {
            const msg = extractItemText(item);
            if (msg) agentMessages.push(msg);
          } else if (o.type === 'item.completed' && item.type === 'error' && item.message) {
            lastErrorEvent = String(item.message);
          } else if (streaming && o.type === 'item.started') {
            const label = fmtCodexActivity(item);
            if (label) {
              try {
                onActivity(label);
              } catch {}
            }
          }
        }
      } else if (o.type === 'turn.failed') {
        failMsg = String(o.error?.message || o.message || 'turn.failed');
      } else if (o.type === 'error' && o.message) {
        lastErrorEvent = String(o.message);
      }
    };

    child.stdout.on('data', (chunk) => {
      lineBuf += chunk.toString('utf8');
      const parts = lineBuf.split('\n');
      lineBuf = parts.pop() || '';
      for (const raw of parts) handleEventLine(raw);
    });

    const { stdout, stderr, code } = await collect(child);
    if (lineBuf.trim()) handleEventLine(lineBuf);

    let replyText = agentMessages.join('\n\n').trim();
    let errClean = (failMsg || stderr.trim() || lastErrorEvent).trim();
    let isError = Boolean(failMsg) || code !== 0;

    if (isError) {
      const combined = `${failMsg}\n${lastErrorEvent}\n${stderr}\n${stdout}`;
      if (/401\s*unauthorized|missing bearer|not logged in|invalid_api_key|authentication failed|login required/i.test(combined)) {
        errClean =
          'Codex CLI 尚未登录或凭据已失效：请在电脑终端运行 codex login（或配置 OPENAI_API_KEY / 自定义 provider）后重试。';
        replyText = '';
        isError = true;
      } else if (/\b429\b|rate[_\s-]?limit|quota|insufficient_quota/i.test(combined)) {
        errClean = 'Codex 额度或频控受限（429），请稍后重试或切换其他引擎。\n' + (failMsg || lastErrorEvent || stderr.trim());
        isError = true;
      }
    }

    return {
      text: replyText,
      stderr: errClean,
      code,
      ...(isError ? { isError: true } : {}),
      sessionId: newSessionId || (!fresh ? sessionId : null),
    };
  },
};
