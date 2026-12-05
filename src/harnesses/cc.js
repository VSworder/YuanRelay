// Claude Code 适配器（兼容 Claude CLI 与 Claude Desktop Code 本地模式）
// 会话库：~/.claude/projects/<编码目录>/<uuid>.jsonl（受 CLAUDE_CONFIG_DIR 控制）
// 续接：claude -p --resume <uuid>（必须在原 cwd 下；支持多 projectsDir 自动合并与 CLAUDE_CONFIG_DIR 透传）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { killTree, collect } from './spawn-util.js';

function normDirKey(p) {
  return path.resolve(String(p || '')).toLowerCase().replace(/[\\/]+$/, '');
}

/** 解析所有待扫描的 Claude Code projects 目录（主目录 + 显式扩展目录 + 自定义 CLAUDE_CONFIG_DIR 场景下的 ~/.claude/projects 兜底） */
export function resolveCcProjectsDirs(cfg) {
  const dirs = [];
  const seen = new Set();
  const add = (p) => {
    if (!p || typeof p !== 'string' || !p.trim()) return;
    const abs = path.resolve(p.trim());
    const key = normDirKey(abs);
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push(abs);
  };
  add(cfg?.projectsDir);
  if (Array.isArray(cfg?.extraProjectsDirs)) {
    for (const d of cfg.extraProjectsDirs) add(d);
  }
  const envCfgDir = process.env.CLAUDE_CONFIG_DIR ? path.resolve(process.env.CLAUDE_CONFIG_DIR) : '';
  const defaultProjects = path.join(os.homedir(), '.claude', 'projects');
  if (
    cfg?.includeDefaultDir === true ||
    (cfg?.includeDefaultDir !== false &&
      envCfgDir &&
      cfg?.projectsDir &&
      normDirKey(cfg.projectsDir) === normDirKey(path.join(envCfgDir, 'projects')))
  ) {
    add(defaultProjects);
  }
  return dirs;
}

/** 定位指定 CC 会话的 .jsonl 文件（兼容多 projectsDir、中文目录名编码与 worktree 路径） */
export function findCcTranscriptFile(cfg, item) {
  if (!item?.id) return null;
  if (item.file && fs.existsSync(item.file)) return item.file;
  const dirs = resolveCcProjectsDirs(cfg);
  const enc = item.cwd ? String(item.cwd).replace(/[^A-Za-z0-9]/g, '-') : '';
  if (enc) {
    for (const root of dirs) {
      const direct = path.join(root, enc, `${item.id}.jsonl`);
      if (fs.existsSync(direct)) return direct;
    }
  }
  const targetName = `${item.id}.jsonl`;
  for (const root of dirs) {
    if (!fs.existsSync(root)) continue;
    let subDirs;
    try {
      subDirs = fs.readdirSync(root);
    } catch {
      continue;
    }
    for (const d of subDirs) {
      const candidate = path.join(root, d, targetName);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** 从本机 Claude Code settings.json / settings.local.json 动态读取已配置模型（零硬编码供应商模型） */
export function discoverCcModels(cfg) {
  const dirs = [];
  const seenDir = new Set();
  const addDir = (d) => {
    if (!d) return;
    const abs = path.resolve(String(d));
    const k = normDirKey(abs);
    if (seenDir.has(k)) return;
    seenDir.add(k);
    dirs.push(abs);
  };
  if (cfg?.projectsDir) addDir(path.dirname(path.resolve(cfg.projectsDir)));
  if (process.env.CLAUDE_CONFIG_DIR) addDir(process.env.CLAUDE_CONFIG_DIR);
  addDir(path.join(os.homedir(), '.claude'));

  const models = [];
  const seen = new Set();
  let defaultModel = '';
  const addModel = (m) => {
    const s = String(m || '').trim();
    if (!s || seen.has(s.toLowerCase())) return;
    seen.add(s.toLowerCase());
    models.push(s);
  };

  for (const dir of dirs) {
    for (const name of ['settings.local.json', 'settings.json']) {
      const f = path.join(dir, name);
      if (!fs.existsSync(f)) continue;
      let j;
      try {
        j = JSON.parse(fs.readFileSync(f, 'utf8'));
      } catch {
        continue;
      }
      if (!j || typeof j !== 'object') continue;
      if (typeof j.model === 'string' && j.model.trim()) {
        if (!defaultModel) defaultModel = j.model.trim();
        addModel(j.model);
      }
      if (j.env && typeof j.env === 'object') {
        const envOrder = [
          'ANTHROPIC_MODEL',
          'ANTHROPIC_DEFAULT_SONNET_MODEL',
          'ANTHROPIC_DEFAULT_OPUS_MODEL',
          'ANTHROPIC_DEFAULT_HAIKU_MODEL',
          'ANTHROPIC_SMALL_FAST_MODEL',
          'CLAUDE_CODE_SUBAGENT_MODEL',
        ];
        for (const k of envOrder) {
          if (typeof j.env[k] === 'string' && j.env[k].trim()) {
            if (!defaultModel && k === 'ANTHROPIC_MODEL') defaultModel = j.env[k].trim();
            addModel(j.env[k]);
          }
        }
        for (const [k, v] of Object.entries(j.env)) {
          if (typeof v === 'string' && /MODEL/i.test(k) && v.trim()) addModel(v);
        }
      }
      if (Array.isArray(j.availableModels)) {
        for (const x of j.availableModels) if (typeof x === 'string') addModel(x);
      }
      if (j.modelSettings && typeof j.modelSettings === 'object') {
        for (const k of Object.keys(j.modelSettings)) addModel(k);
      }
      if (j.modelOverrides && typeof j.modelOverrides === 'object') {
        for (const v of Object.values(j.modelOverrides)) if (typeof v === 'string') addModel(v);
      }
    }
  }
  return { defaultModel, models };
}

/** 被动读取 Claude Desktop Code 模式的本地 UI 会话索引（仅提取 cliSessionId -> 标题，失败静默忽略） */
function loadDesktopCodeMeta(cfg) {
  const map = new Map();
  if (cfg?.scanDesktopMeta === false) return map;
  const roots = [];
  if (Array.isArray(cfg?.desktopMetaDirs)) {
    for (const d of cfg.desktopMetaDirs) if (d) roots.push(path.resolve(d));
  } else {
    const localApp = process.env.LOCALAPPDATA || '';
    const appData = process.env.APPDATA || '';
    if (localApp) {
      const claudeData = path.join(localApp, 'Claude-Data');
      try {
        if (fs.existsSync(claudeData)) {
          for (const ent of fs.readdirSync(claudeData, { withFileTypes: true })) {
            if (ent.isDirectory()) roots.push(path.join(claudeData, ent.name, 'claude-code-sessions'));
          }
        }
      } catch {}
      const pkgs = path.join(localApp, 'Packages');
      try {
        if (fs.existsSync(pkgs)) {
          for (const ent of fs.readdirSync(pkgs, { withFileTypes: true })) {
            if (ent.isDirectory() && /^Claude_/i.test(ent.name)) {
              roots.push(path.join(pkgs, ent.name, 'LocalCache', 'Roaming', 'Claude', 'claude-code-sessions'));
            }
          }
        }
      } catch {}
    }
    if (appData) roots.push(path.join(appData, 'Claude', 'claude-code-sessions'));
  }

  const walk = (dir, depth) => {
    if (depth > 4 || !fs.existsSync(dir)) return;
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
      } else if (ent.isFile() && ent.name.endsWith('.json') && ent.name !== 'scheduled-tasks.json') {
        try {
          const st = fs.statSync(full);
          if (st.size === 0 || st.size > 256 * 1024) continue;
          const o = JSON.parse(fs.readFileSync(full, 'utf8'));
          if (!o || typeof o !== 'object') continue;
          const sid = String(o.cliSessionId || o.cli_session_id || '').trim();
          if (!sid) continue;
          const title = String(o.title || o.name || o.customTitle || '').trim();
          map.set(sid, { title });
        } catch {}
      }
    }
  };
  for (const r of roots) walk(r, 0);
  return map;
}

/** 从会话文件头部取 cwd 和第一条用户消息 */
async function readHeadMeta(file, maxLines = 400) {
  const stream = fs.createReadStream(file, { encoding: 'utf8' });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let cwd = null;
  let title = null;
  let n = 0;
  try {
    for await (const line of rl) {
      if (++n > maxLines) break;
      if (!line || line[0] !== '{') continue;
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        continue;
      }
      if (!cwd && typeof o.cwd === 'string') cwd = o.cwd;
      if (!title && o.type === 'user' && o.message) {
        const c = o.message.content;
        let t = '';
        if (typeof c === 'string') t = c;
        else if (Array.isArray(c)) t = c.find((b) => b && b.type === 'text')?.text || '';
        t = String(t).trim();
        // 跳过本地命令回显、中断提示这类噪音
        if (t && !t.startsWith('<') && !t.startsWith('[Request interrupted')) title = t;
      }
      if (cwd && title) break;
    }
  } finally {
    rl.close();
    stream.destroy();
  }
  return { cwd, title };
}

/** 文件尾部取 AI 生成的标题（ai-title 通常写在会话末尾） */
async function readAiTitle(file, windowBytes = 128 * 1024) {
  const st = fs.statSync(file);
  const start = Math.max(0, st.size - windowBytes);
  const stream = fs.createReadStream(file, { encoding: 'utf8', start });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let title = null;
  try {
    for await (const line of rl) {
      if (!line || line[0] !== '{') continue;
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        continue;
      }
      if (o.type === 'ai-title' && o.aiTitle) title = o.aiTitle;
    }
  } finally {
    rl.close();
    stream.destroy();
  }
  return title;
}

/** 把 tool_use 压成简短活动标签供 60s 进度报展示 */
function fmtToolActivity(name, input) {
  const n = String(name || 'tool').replace(/^mcp__[^_]+__/, '');
  if (!input || typeof input !== 'object') return n;
  const fp = input.file_path || input.path || input.notebook_path;
  if (typeof fp === 'string' && fp.trim()) {
    const base = path.basename(fp.trim().replace(/[\\/]+$/, '')) || fp.trim().slice(0, 30);
    return `${n} ${base}`;
  }
  const cmd = input.command || input.cmd;
  if (typeof cmd === 'string' && cmd.trim()) {
    const c = cmd.replace(/\s+/g, ' ').trim();
    return `${n} "${c.length > 32 ? c.slice(0, 32) + '…' : c}"`;
  }
  const q = input.query || input.pattern || input.url;
  if (typeof q === 'string' && q.trim()) {
    const s = q.replace(/\s+/g, ' ').trim();
    return `${n} "${s.length > 28 ? s.slice(0, 28) + '…' : s}"`;
  }
  return n;
}

/** 从 --output-format json / stream-json 的结果里取正文和新会话 id */
function parseResult(stdout) {
  const lines = stdout.split('\n').filter((l) => l.trim().startsWith('{'));
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const o = JSON.parse(lines[i]);
      if (o && o.type === 'result') return { text: o.result ?? '', sessionId: o.session_id || null, isError: !!o.is_error };
    } catch {
      /* 不是这一行 */
    }
  }
  return { text: stdout.trim(), sessionId: null, isError: false };
}

export default {
  id: 'cc',
  label: 'Claude Code',

  async list(cfg) {
    const roots = resolveCcProjectsDirs(cfg);
    if (!roots.length) return [];
    const desktopMeta = loadDesktopCodeMeta(cfg);
    const byId = new Map();
    for (const root of roots) {
      if (!fs.existsSync(root)) continue;
      const configDir = path.dirname(root);
      let projectDirs;
      try {
        projectDirs = fs.readdirSync(root);
      } catch {
        continue;
      }
      for (const dirName of projectDirs) {
        const dir = path.join(root, dirName);
        let st;
        try {
          st = fs.statSync(dir);
        } catch {
          continue;
        }
        if (!st.isDirectory()) continue;
        let files;
        try {
          files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl'));
        } catch {
          continue;
        }
        for (const f of files) {
          const file = path.join(dir, f);
          let fst;
          try {
            fst = fs.statSync(file);
          } catch {
            continue;
          }
          const id = f.replace(/\.jsonl$/, '');
          const prev = byId.get(id);
          if (prev && prev.mtime >= fst.mtimeMs) continue;
          let meta = { cwd: null, title: null };
          try {
            meta = await readHeadMeta(file);
          } catch {
            /* 读不动就降级 */
          }
          // 没有 cwd 的都是空壳（只有 ai-title 没有对话），列出来也没法续接
          if (!meta.cwd) continue;
          let aiTitle = null;
          try {
            aiTitle = await readAiTitle(file);
          } catch {
            /* ignore */
          }
          const dMeta = desktopMeta.get(id);
          byId.set(id, {
            harness: 'cc',
            id,
            cwd: meta.cwd,
            title: dMeta?.title || aiTitle || meta.title || '(无标题)',
            mtime: fst.mtimeMs,
            projectDir: dirName,
            file,
            configDir,
            ...(dMeta ? { source: 'desktop-code' } : {}),
          });
        }
      }
    }
    const out = [...byId.values()];
    out.sort((a, b) => b.mtime - a.mtime);
    return out;
  },

  newId() {
    return crypto.randomUUID();
  },

  async run(cfg, { sessionId, cwd, text, fresh, fork, signal, onActivity, configDir, model, effort }) {
    const streaming = typeof onActivity === 'function';
    const args = streaming
      ? ['-p', '--output-format', 'stream-json', '--verbose']
      : ['-p', '--output-format', 'json'];
    if (fresh) args.push('--session-id', sessionId);
    else {
      args.push('--resume', sessionId);
      if (fork) args.push('--fork-session');
    }
    args.push('--permission-mode', cfg.permissionMode || 'acceptEdits');
    if (model && String(model).trim()) args.push('--model', String(model).trim());
    if (effort && /^(low|medium|high)$/i.test(String(effort).trim())) {
      args.push('--effort', String(effort).trim().toLowerCase());
    }
    if (Array.isArray(cfg.extraArgs)) args.push(...cfg.extraArgs);
    // -p 没有宿主弹窗：这里的工具直接放行，否则远程会话一律被拒
    const allowed = Array.isArray(cfg.allowedTools) ? cfg.allowedTools.filter(Boolean) : [];
    if (allowed.length) {
      args.push('--allowedTools', ...allowed);
    }
    // 高风险操作显式禁用：远端执行删除/推送这类动作必须在电脑前
    const denied = Array.isArray(cfg.disallowedTools) ? cfg.disallowedTools.filter(Boolean) : [];
    if (denied.length) {
      args.push('--disallowedTools', ...denied);
    }
    if (allowed.length || denied.length) args.push('--'); // 变长参数会吞掉提示词
    args.push(text);

    const workCwd = cwd && fs.existsSync(cwd) ? cwd : cfg.defaultCwd;
    const env = configDir ? { ...process.env, CLAUDE_CONFIG_DIR: configDir } : process.env;
    const child = spawn(cfg.command, [...(cfg.commandArgs || []), ...args], {
      cwd: workCwd,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (signal) signal.addEventListener('abort', () => killTree(child.pid), { once: true });

    if (streaming) {
      let lineBuf = '';
      child.stdout.on('data', (chunk) => {
        lineBuf += chunk.toString('utf8');
        const parts = lineBuf.split('\n');
        lineBuf = parts.pop() || '';
        for (const raw of parts) {
          const line = raw.trim();
          if (!line || line[0] !== '{') continue;
          try {
            const o = JSON.parse(line);
            if (o.type === 'assistant' && Array.isArray(o.message?.content)) {
              for (const b of o.message.content) {
                if (b && b.type === 'tool_use') {
                  try {
                    onActivity(fmtToolActivity(b.name, b.input));
                  } catch {}
                }
              }
            }
          } catch {}
        }
      });
    }

    const { stdout, stderr, code } = await collect(child);
    const parsed = parseResult(stdout);
    return { text: parsed.text, stderr: stderr.trim(), code, sessionId: parsed.sessionId, isError: parsed.isError };
  },

  /** 后台正在跑的会话（claude agents --json）。resume 这些会直接被 CC 拒绝。 */
  async agents(cfg) {
    const child = spawn(cfg.command, [...(cfg.commandArgs || []), 'agents', '--json'], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const { stdout, code } = await collect(child, 8 * 1024 * 1024, 5000);
    if (code !== 0) return [];
    try {
      const j = JSON.parse(stdout.trim());
      return Array.isArray(j) ? j : [];
    } catch {
      return [];
    }
  },
};
