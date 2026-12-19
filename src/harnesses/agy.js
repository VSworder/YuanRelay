// agy（Antigravity CLI）适配器
// 列表：agy conversations list --limit 0 --sort age + 可选只读扫描桌面版 ~/.gemini/antigravity/brain
// 精准工作区硬制度：优先通过无锁只读 SQLite 读取官方 conversation_summaries.db 的 workspace_uris 与 title，
// 绝不靠猜测 tool_calls 频次误把无关源码目录当成工作区。
// 续接：agy -p --conversation <id> "<text>"
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { killTree, collect } from './spawn-util.js';
import { getPairByDesktop } from '../handoff.js';

const UUID_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/;
const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_SQL_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DESKTOP_HEAD_BYTES = 128 * 1024;
const DESKTOP_SCAN_LINES = 60;

let sqliteModPromise = null;
function getSqliteMod() {
  if (!sqliteModPromise) {
    sqliteModPromise = import('node:sqlite').catch(() => null);
  }
  return sqliteModPromise;
}

function readHeadUtf8(file, maxBytes = DESKTOP_HEAD_BYTES) {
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

function extractDesktopTitle(rawContent) {
  const s = String(rawContent || '');
  const m = s.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  const body = m ? m[1] : s.replace(/<[A-Z_]+>[\s\S]*?<\/[A-Z_]+>/g, '');
  const firstLine = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!firstLine) return '';
  return firstLine.length > 80 ? `${firstLine.slice(0, 80)}…` : firstLine;
}

function parseWorkspaceUri(rawUris) {
  if (!rawUris) return null;
  let list = [];
  if (Array.isArray(rawUris)) {
    list = rawUris;
  } else if (typeof rawUris === 'string') {
    const trimmed = rawUris.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) list = parsed;
      else if (typeof parsed === 'string') list = [parsed];
    } catch {
      list = [trimmed];
    }
  }
  for (const item of list) {
    if (typeof item !== 'string' || !item.trim()) continue;
    let p = item.trim();
    try {
      if (/^file:\/\//i.test(p)) {
        // 先解码 %3A 等盘符编码，再用 fileURLToPath 规范化为本地绝对路径
        const normUrl = p.replace(/^file:\/\/\/([a-zA-Z])%3[aA]\//, 'file:///$1:/');
        p = fileURLToPath(normUrl);
      }
      if (/^[a-z]:[\\/]/.test(p)) {
        p = p[0].toUpperCase() + p.slice(1);
      }
      const abs = path.resolve(p);
      if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
        return abs;
      }
    } catch {
      /* ignore invalid uri */
    }
  }
  return null;
}

function pickColumn(colNames, candidates) {
  const lowMap = new Map(colNames.map((c) => [c.toLowerCase(), c]));
  for (const cand of candidates) {
    const hit = lowMap.get(cand.toLowerCase());
    if (hit && SAFE_SQL_IDENT.test(hit)) return hit;
  }
  return null;
}

function queryTableIntoMap(db, tableName, map, { onlyFillMissing = false } = {}) {
  if (!SAFE_SQL_IDENT.test(tableName)) return;
  let cols;
  try {
    cols = db.prepare(`PRAGMA table_info("${tableName}")`).all().map((r) => String(r.name || ''));
  } catch {
    return;
  }
  const idCol = pickColumn(cols, ['conversation_id', 'session_id', 'id']);
  const wsCol = pickColumn(cols, ['workspace_uris', 'workspaces', 'workspace', 'workspace_uri', 'cwd']);
  if (!idCol || !wsCol) return;
  const titleCol = pickColumn(cols, ['title', 'name', 'preview']);
  const srcCol = pickColumn(cols, ['source']);

  const selectCols = [`"${idCol}" AS _id`, `"${wsCol}" AS _ws`];
  if (titleCol) selectCols.push(`"${titleCol}" AS _title`);
  if (srcCol) selectCols.push(`"${srcCol}" AS _src`);

  let rows;
  try {
    rows = db.prepare(`SELECT ${selectCols.join(', ')} FROM "${tableName}"`).all();
  } catch {
    return;
  }
  for (const r of rows) {
    const id = String(r._id || '').trim();
    if (!id) continue;
    const prev = map.get(id);
    if (onlyFillMissing && prev?.cwd) continue;
    const cwd = parseWorkspaceUri(r._ws);
    const title = titleCol ? String(r._title || '').trim() : '';
    const source = srcCol ? String(r._src || '').trim() : '';
    if (!prev) {
      map.set(id, { title, cwd, source });
    } else {
      map.set(id, {
        title: prev.title || title,
        cwd: prev.cwd || cwd,
        source: prev.source || source,
      });
    }
  }
}

/**
 * 零锁零写只读动态自省 Antigravity conversation_summaries.db 的官方标题与精准 workspace。
 * 使用 ?mode=ro&immutable=1 绝不创建 -shm/-wal 伴生文件，绝不干扰运行中的桌面版或 CLI。
 * 动态适配主表与列名变化，并在主表缺失时顺查同库 conversations_fts 备选。
 */
async function loadSummaryIndex(dbPath) {
  const map = new Map();
  if (!dbPath) return map;
  let realPath;
  try {
    if (!fs.existsSync(dbPath)) return map;
    realPath = fs.realpathSync(dbPath);
  } catch {
    return map;
  }
  const mod = await getSqliteMod();
  if (!mod?.DatabaseSync) return map;
  let db = null;
  try {
    const uri = 'file:///' + realPath.replace(/\\/g, '/') + '?mode=ro&immutable=1';
    db = new mod.DatabaseSync(uri, { readOnly: true });
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view')")
      .all()
      .map((r) => String(r.name || ''))
      .filter((n) => SAFE_SQL_IDENT.test(n) && !n.startsWith('sqlite_'));

    const isFtsShadow = (n) => /_(data|idx|content|docsize|config)$/i.test(n);
    const primaryTables = [];
    const ftsTables = [];
    for (const n of tables) {
      if (isFtsShadow(n)) continue;
      if (/fts/i.test(n)) ftsTables.push(n);
      else primaryTables.push(n);
    }
    // 优先查 conversation_summaries，其次其他非 FTS 主表，最后用 FTS 补缺
    primaryTables.sort((a, b) => (a === 'conversation_summaries' ? -1 : b === 'conversation_summaries' ? 1 : 0));
    for (const t of primaryTables) queryTableIntoMap(db, t, map, { onlyFillMissing: false });
    for (const t of ftsTables) queryTableIntoMap(db, t, map, { onlyFillMissing: true });
  } catch {
    /* 只读降级：遇沙箱拦截或库损坏安全返回空映射 */
  } finally {
    try {
      if (db) db.close();
    } catch {}
  }
  return map;
}

function extractFirstRequestTitle(file) {
  let linesRead = 0;
  try {
    const head = readHeadUtf8(file, DESKTOP_HEAD_BYTES);
    for (const line of head.split('\n')) {
      if (!line.startsWith('{')) continue;
      linesRead++;
      if (linesRead > DESKTOP_SCAN_LINES) break;
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        continue;
      }
      if (o.type === 'USER_INPUT' && (o.source === 'USER_EXPLICIT' || String(o.content || '').includes('<USER_REQUEST>'))) {
        const title = extractDesktopTitle(o.content);
        if (title) return title;
      }
    }
  } catch {
    /* ignore */
  }
  return '';
}

// Write access requires a current App index match, never a remembered handoff path.
export async function desktopWorkspace(cfg, id) {
  const root = cfg?.desktopBrainDir ? path.dirname(cfg.desktopBrainDir) : path.join(os.homedir(), '.gemini', 'antigravity');
  const db = cfg?.desktopSummaryDb ?? path.join(root, 'conversation_summaries.db');
  return (await loadSummaryIndex(db)).get(id)?.cwd || null;
}

export async function listDesktopBrain(cfg, cliIdSet = new Set(), indexedOnly = false) {
  if (cfg?.includeDesktop === false) return [];
  const defaultRoot = path.join(os.homedir(), '.gemini', 'antigravity');
  const brainDir = cfg?.desktopBrainDir || path.join(defaultRoot, 'brain');
  if (!brainDir || !fs.existsSync(brainDir)) return [];
  const dbPath =
    cfg?.desktopSummaryDb !== undefined
      ? cfg.desktopSummaryDb
      : cfg?.desktopBrainDir
        ? path.join(path.dirname(cfg.desktopBrainDir), 'conversation_summaries.db')
        : path.join(defaultRoot, 'conversation_summaries.db');
  const summaryMap = await loadSummaryIndex(dbPath);

  let entries;
  try {
    entries = fs.readdirSync(brainDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const items = [];
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const id = ent.name;
    if (!UUID_EXACT_RE.test(id)) continue;
    if (cliIdSet.has(id)) continue;
    const file = path.join(brainDir, id, '.system_generated', 'logs', 'transcript.jsonl');
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      continue;
    }
    if (!st.isFile() || st.size === 0) continue;
    const meta = summaryMap.get(id);
    if (indexedOnly && !meta?.cwd) continue;
    const title = meta?.title || extractFirstRequestTitle(file) || '(Antigravity 桌面版会话)';
    // 精准工作区硬制度：第一顺位官方 SQLite；若未来 DB 改格式读空，回退 data/handoffs/index.json 本地已确认锚定
    let exactCwd = meta?.cwd || null;
    if (!exactCwd) {
      const anchored = getPairByDesktop(id)?.workspace;
      if (anchored && fs.existsSync(anchored) && fs.statSync(anchored).isDirectory()) {
        exactCwd = path.resolve(anchored);
      }
    }
    items.push({
      harness: 'agy',
      id,
      title,
      cwd: exactCwd,
      cwdExact: Boolean(exactCwd),
      desktopIndexed: Boolean(meta?.cwd),
      mtime: st.mtimeMs,
      source: 'desktop',
      readOnly: true,
      extra: { source: 'desktop', size: st.size, cwdExact: Boolean(exactCwd) },
    });
  }
  return items;
}

function parseTable(out) {
  const items = [];
  for (const line of out.split('\n')) {
    const m = line.match(UUID_RE);
    if (!m) continue;
    const cols = line.trim().split(/\s{2,}/);
    const id = m[1];
    const size = cols[1] || '';
    const modified = cols[2] || '';
    const status = cols[3] || '';
    const title = cols.slice(4).join('  ') || '(untitled)';
    const ms = Date.parse(modified.replace(' ', 'T'));
    items.push({
      harness: 'agy',
      id,
      title,
      mtime: Number.isNaN(ms) ? 0 : ms,
      source: 'cli',
      readOnly: false,
      extra: { size, status, source: 'cli' },
    });
  }
  return items;
}

async function listRaw(cfg, signal) {
  const child = spawn(cfg.command, ['conversations', 'list', '--limit', '0', '--sort', 'age'], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (signal) signal.addEventListener('abort', () => killTree(child.pid), { once: true });
  const { stdout, stderr, code } = await collect(child);
  if (code !== 0) throw new Error(stderr.trim() || `agy 退出码 ${code}`);
  return parseTable(stdout);
}

export default {
  id: 'agy',
  label: 'Antigravity',

  async list(cfg) {
    let cliItems = [];
    try {
      cliItems = await listRaw(cfg);
      const cliDbPath =
        cfg?.cliSummaryDb !== undefined
          ? cfg.cliSummaryDb
          : path.join(os.homedir(), '.gemini', 'antigravity-cli', 'conversation_summaries.db');
      const cliSummaryMap = await loadSummaryIndex(cliDbPath);
      for (const it of cliItems) {
        const meta = cliSummaryMap.get(it.id);
        if (meta?.cwd) {
          it.cwd = meta.cwd;
          it.cwdExact = true;
        } else {
          it.cwd = cfg.defaultCwd || null;
          it.cwdExact = false;
        }
      }
    } catch {
      // agy CLI 依赖代理，连不上时不要拖垮整个列表，也不要阻断本地桌面版只读扫描
      cliItems = [];
    }
    const cliIds = new Set(cliItems.map((x) => x.id));
    const desktopItems = await listDesktopBrain(cfg, cliIds);
    return [...cliItems, ...desktopItems].sort((a, b) => b.mtime - a.mtime);
  },

  async run(cfg, { sessionId, cwd, text, fresh, signal, model }) {
    let before = [];
    if (fresh) {
      try {
        before = new Set((await listRaw(cfg, signal)).map((x) => x.id));
      } catch {
        /* ignore */
      }
    }
    // 列表期间被 /stop 或超时中止：不能再照常 spawn 主进程
    if (signal?.aborted) return { text: '', stderr: 'aborted', code: -1, sessionId: null, aborted: true };
    // 注意：agy 的 -p 会把紧跟其后的 token 当提示词，所以提示词必须贴着 -p 用 = 连接，
    // 其他 flag 全部放在 -p 之前（否则报 "took --xxx as its prompt"）。
    const args = [];
    if (!fresh) args.push('--conversation', sessionId);
    if (model && String(model).trim()) args.push('--model', String(model).trim());
    if (Array.isArray(cfg.extraArgs)) args.push(...cfg.extraArgs);
    args.push('-p=' + text);

    const runOnce = async () => {
      const child = spawn(cfg.command, args, {
        cwd: cwd || cfg.defaultCwd,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (signal) signal.addEventListener('abort', () => killTree(child.pid), { once: true });
      return await collect(child);
    };

    let { stdout, stderr, code } = await runOnce();
    let errClean = stderr.trim();
    const isTransientEligibilityErr = (outStr, errStr, c) =>
      c !== 0 &&
      !String(outStr || '').trim() &&
      /Eligibility check failed:.*(?:EOF|reset|timeout|ECONNRESET|TLS|connection closed|broken pipe)/i.test(errStr);

    // 启动前鉴权/资格检查阶段遭遇瞬时代理抖动（未进模型、零副作用）：静默等待 1.5s 重试 1 次
    if (isTransientEligibilityErr(stdout, errClean, code) && !signal?.aborted) {
      await new Promise((r) => setTimeout(r, 1500));
      if (!signal?.aborted) {
        ({ stdout, stderr, code } = await runOnce());
        errClean = stderr.trim();
      }
    }

    let isError = false;
    if (code !== 0) {
      const combined = errClean + '\n' + stdout;
      if (/please sign in|not logged into antigravity|authentication required|please visit the url to log in/i.test(combined)) {
        errClean = 'agy CLI 登录已过期或尚未登录：请在电脑终端运行一次 agy 完成 Google 登录后重试。';
        stdout = '';
        isError = true;
      } else if (/\b429\b|quota|rate limit/i.test(combined)) {
        errClean = 'agy 额度受限（429），可在启动器将前台切回 cc（本子通用）。\n' + errClean;
      } else if (isTransientEligibilityErr(stdout, errClean, code)) {
        errClean = 'agy 联网/代理瞬时抖动（自动重试 1 次仍失败），请稍后重发或检查代理。\n' + errClean;
      }
    }

    let newId = null;
    if (fresh && code === 0) {
      try {
        const after = await listRaw(cfg, signal);
        const created = after.filter((x) => !before.has(x.id));
        created.sort((a, b) => b.mtime - a.mtime);
        newId = created[0]?.id || after[0]?.id || null;
      } catch {
        /* ignore */
      }
    }
    return {
      text: stdout.trim(),
      stderr: errClean,
      code,
      ...(isError ? { isError: true } : {}),
      sessionId: newId || (!fresh ? sessionId : null),
    };
  },
};
