// OpenCode（opencode-ai）适配器
// 会话库：无锁只读 SQLite（$XDG_DATA_HOME/opencode/opencode.db 或 ~/.local/share/opencode/opencode.db）
// 驱动：opencode run --format json [--dir <cwd>] [-s <id>]，提示词经 stdin 传入并立即关闭（避免挂起与 Windows 命令行长度限制）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { killTree, collect } from './spawn-util.js';

const SAFE_SQL_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

let sqliteModPromise = null;
function getSqliteMod() {
  if (!sqliteModPromise) {
    sqliteModPromise = import('node:sqlite').catch(() => null);
  }
  return sqliteModPromise;
}

export function resolveOpenCodeDbPath(cfg) {
  if (cfg?.dbPath && String(cfg.dbPath).trim()) return path.resolve(String(cfg.dbPath).trim());
  if (cfg?.dataDir && String(cfg.dataDir).trim()) {
    const d = path.resolve(String(cfg.dataDir).trim());
    const direct = path.join(d, 'opencode.db');
    if (fs.existsSync(direct)) return direct;
    const nested = path.join(d, 'opencode', 'opencode.db');
    if (fs.existsSync(nested)) return nested;
    return direct;
  }
  const xdg =
    (cfg?.env?.XDG_DATA_HOME && String(cfg.env.XDG_DATA_HOME).trim()) ||
    (process.env.XDG_DATA_HOME && process.env.XDG_DATA_HOME.trim());
  if (xdg) return path.join(path.resolve(xdg), 'opencode', 'opencode.db');
  return path.join(os.homedir(), '.local', 'share', 'opencode', 'opencode.db');
}

function normDir(p) {
  if (!p || typeof p !== 'string') return null;
  let s = p.trim();
  if (!s) return null;
  if (/^[a-z]:[\\/]/.test(s)) s = s[0].toUpperCase() + s.slice(1);
  try {
    return path.resolve(s);
  } catch {
    return s;
  }
}

function clip(s, max = 36) {
  const c = String(s || '').replace(/\s+/g, ' ').trim();
  return c.length > max ? `${c.slice(0, max)}…` : c;
}

function fmtOpenCodeActivity(toolName, input, title) {
  const name = String(toolName || 'tool').replace(/^mcp__[^_]+__/, '');
  if (input && typeof input === 'object') {
    const fp = input.filePath || input.file_path || input.path;
    if (typeof fp === 'string' && fp.trim()) {
      return `${name} ${path.basename(fp.trim().replace(/[\\/]+$/, ''))}`;
    }
    const cmd = input.command || input.cmd;
    if (typeof cmd === 'string' && cmd.trim()) {
      return `${name} "${clip(cmd, 32)}"`;
    }
    const q = input.pattern || input.query || input.url;
    if (typeof q === 'string' && q.trim()) {
      return `${name} "${clip(q, 28)}"`;
    }
  }
  if (typeof title === 'string' && title.trim()) {
    return `${name} ${clip(title, 30)}`;
  }
  return name;
}

function spawnOpenCode(cfg, args, { cwd, env }) {
  const cmd = String(cfg.command || 'opencode').trim();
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

async function listFromDb(dbPath) {
  if (!dbPath || !fs.existsSync(dbPath)) return [];
  const mod = await getSqliteMod();
  if (!mod?.DatabaseSync) return [];
  let realPath;
  try {
    realPath = fs.realpathSync(dbPath);
  } catch {
    return [];
  }
  let db = null;
  try {
    const uri = 'file:///' + realPath.replace(/\\/g, '/') + '?mode=ro&immutable=1';
    db = new mod.DatabaseSync(uri, { readOnly: true });
    const cols = db
      .prepare('PRAGMA table_info("session")')
      .all()
      .map((r) => String(r.name || ''))
      .filter((c) => SAFE_SQL_IDENT.test(c));
    if (!cols.includes('id') || !cols.includes('directory')) return [];

    const hasParent = cols.includes('parent_id');
    const hasArchived = cols.includes('time_archived');
    const hasUpdated = cols.includes('time_updated');
    const hasCreated = cols.includes('time_created');
    const hasTitle = cols.includes('title');

    const selectCols = ['"id"', '"directory"'];
    if (hasTitle) selectCols.push('"title"');
    if (hasUpdated) selectCols.push('"time_updated"');
    if (hasCreated) selectCols.push('"time_created"');

    const where = [];
    if (hasParent) where.push('"parent_id" IS NULL');
    if (hasArchived) where.push('"time_archived" IS NULL');
    const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    const orderSql = hasUpdated ? ' ORDER BY "time_updated" DESC' : hasCreated ? ' ORDER BY "time_created" DESC' : '';

    const rows = db.prepare(`SELECT ${selectCols.join(', ')} FROM "session"${whereSql}${orderSql}`).all();
    const out = [];
    for (const r of rows) {
      const id = String(r.id || '').trim();
      const cwd = normDir(r.directory);
      if (!id || !cwd) continue;
      const mtime = Number(r.time_updated || r.time_created || 0);
      const title = String(r.title || '').trim() || '(OpenCode 会话)';
      out.push({
        harness: 'opencode',
        id,
        cwd,
        title,
        mtime: Number.isFinite(mtime) ? mtime : 0,
      });
    }
    return out;
  } catch {
    return [];
  } finally {
    try {
      if (db) db.close();
    } catch {}
  }
}

export default {
  id: 'opencode',
  label: 'OpenCode',

  async list(cfg) {
    const dbPath = resolveOpenCodeDbPath(cfg);
    return listFromDb(dbPath);
  },

  newId() {
    return null; // id 由 --format json 首条事件的 sessionID 给出
  },

  async run(cfg, { sessionId, cwd, text, fresh, signal, onActivity, model }) {
    const workCwd = cwd || cfg.defaultCwd || process.cwd();
    const args = ['run', '--format', 'json'];
    if (!fresh && sessionId) args.push('-s', sessionId);
    if (workCwd) args.push('--dir', workCwd);
    const effModel = (model && String(model).trim()) || (cfg.model && String(cfg.model).trim()) || '';
    if (effModel) args.push('-m', effModel);
    if (cfg.agent && String(cfg.agent).trim()) args.push('--agent', String(cfg.agent).trim());
    if (Array.isArray(cfg.extraArgs)) args.push(...cfg.extraArgs);

    const env = { ...process.env, ...(cfg.env || {}) };
    const child = spawnOpenCode(cfg, args, { cwd: workCwd, env });
    if (signal) signal.addEventListener('abort', () => killTree(child.pid), { once: true });

    // opencode run 非交互管道下必须写入并关闭 stdin，否则会一直阻塞等 EOF
    try {
      child.stdin.end(String(text ?? ''));
    } catch {
      /* ignore broken pipe */
    }

    const streaming = typeof onActivity === 'function';
    let newSessionId = null;
    const textParts = [];
    let eventErr = '';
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
      const sid = o.sessionID || o.part?.sessionID;
      if (sid && !newSessionId) newSessionId = String(sid);

      if (o.type === 'text') {
        const t = o.part?.text ?? o.text;
        if (typeof t === 'string' && t.trim()) textParts.push(t.trim());
      } else if (o.type === 'tool_use') {
        if (streaming) {
          const part = o.part || {};
          const label = fmtOpenCodeActivity(part.tool || o.tool, part.state?.input, part.state?.title);
          if (label) {
            try {
              onActivity(label);
            } catch {}
          }
        }
      } else if (o.type === 'error') {
        const m = o.error?.message || o.error?.data?.message || o.message || (typeof o.error === 'string' ? o.error : '');
        if (m) eventErr = String(m);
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

    let replyText = textParts.join('\n\n').trim();
    let errClean = (eventErr || stderr.trim()).trim();
    let isError = Boolean(eventErr) || code !== 0;

    if (isError) {
      const combined = `${eventErr}\n${stderr}\n${stdout}`;
      if (/provider not found|api[_\s-]?key|unauthorized|\b401\b|credential|no model|model not found/i.test(combined)) {
        errClean =
          'OpenCode 未配置可用模型或认证失败：请在电脑终端运行 opencode providers login，或在 config.json 的 opencode.model 指定可用模型（如免费模型 opencode/deepseek-v4.1-flash-free）。';
        replyText = '';
        isError = true;
      } else if (/\b429\b|rate[_\s-]?limit|quota/i.test(combined)) {
        errClean = 'OpenCode 模型额度或频控受限（429），请稍后重试或切换其他引擎。\n' + (eventErr || stderr.trim());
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
