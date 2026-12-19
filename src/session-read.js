// 读别人的会话转录尾部/按关键词翻旧账：cc（jsonl）/ dsh（多帧 zstd）/ agy（transcript.jsonl）/ codex（rollout jsonl）/ opencode（opencode.db）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { decodeAll } from './zstd.js';
import { findCcTranscriptFile } from './harnesses/cc.js';
import { findRolloutFile } from './harnesses/codex.js';
import { resolveOpenCodeDbPath } from './harnesses/opencode.js';

const requireSync = createRequire(import.meta.url);
let cachedSqlite = undefined;
function getSqliteSync() {
  if (cachedSqlite !== undefined) return cachedSqlite;
  try {
    cachedSqlite = requireSync('node:sqlite');
  } catch {
    cachedSqlite = null;
  }
  return cachedSqlite;
}

const MAX_TURNS = 8;
const CC_TAIL_BYTES = 512 * 1024;
const CC_SEARCH_BYTES = 4 * 1024 * 1024;
const FULL_TRANSCRIPT_BYTES = 8 * 1024 * 1024;
const FULL_CHECKPOINT_SCAN_BYTES = 16 * 1024 * 1024;
const SCHEMA_MISMATCH_MIN_BYTES = 2048;

function textOf(content) {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim();
}

function readTailUtf8(file, maxBytes = CC_TAIL_BYTES) {
  const st = fs.statSync(file);
  const start = Math.max(0, st.size - maxBytes);
  const len = st.size - start;
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, buf, 0, len, start);
  } finally {
    fs.closeSync(fd);
  }
  return buf.toString('utf8');
}

function unquoteJsonStr(v) {
  if (typeof v !== 'string') return v;
  const s = v.trim();
  if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
    try {
      const p = JSON.parse(s);
      if (typeof p === 'string') return p;
    } catch {}
  }
  return s;
}

function clipOneLine(s, max = 45) {
  const clean = String(s || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/** 把单次工具调用压缩成精简可读标签（只留工具名 + 文件名/命令片段，绝不带大段 diff 或内容） */
function summarizeToolCall(rawName, rawArgs) {
  const name = String(rawName || 'tool').replace(/^mcp__[^_]+__/, '');
  let args = rawArgs;
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args);
    } catch {
      args = {};
    }
  }
  if (!args || typeof args !== 'object') return name;

  const pick = (...keys) => {
    for (const k of keys) {
      if (args[k] !== undefined && args[k] !== null && args[k] !== '') {
        return unquoteJsonStr(args[k]);
      }
    }
    return '';
  };

  const fileVal = pick('file_path', 'filePath', 'path', 'Path', 'TargetFile', 'AbsolutePath', 'NotebookPath');
  if (fileVal && typeof fileVal === 'string') {
    const base = path.basename(fileVal.replace(/[\\/]+$/, '')) || clipOneLine(fileVal, 36);
    return `${name} ${base}`;
  }

  const cmdVal = pick('command', 'CommandLine', 'cmd');
  if (cmdVal && typeof cmdVal === 'string') {
    return `${name} "${clipOneLine(cmdVal, 45)}"`;
  }

  const queriesVal = args.queries;
  if (Array.isArray(queriesVal) && queriesVal.length) {
    return `${name} "${clipOneLine(queriesVal.slice(0, 2).join(' / '), 40)}"`;
  }

  const qVal = pick('query', 'Query', 'pattern', 'Pattern', 'url', 'Url', 'filename', 'workspace');
  if (qVal && typeof qVal === 'string') {
    return `${name} "${clipOneLine(qVal, 40)}"`;
  }

  const sumVal = pick('toolSummary', 'description');
  if (sumVal && typeof sumVal === 'string') {
    return `${name} "${clipOneLine(sumVal, 40)}"`;
  }

  return name;
}

/** 合并一轮内的工具轨迹：去重、最多 8 项、总长 ≤ 280 字 */
function compactToolsList(list, maxItems = 8, maxChars = 280) {
  const dedup = [];
  for (const item of list) {
    if (!item) continue;
    if (dedup[dedup.length - 1] !== item) dedup.push(item);
  }
  if (!dedup.length) return '';
  const shown = dedup.slice(0, maxItems);
  const extra = dedup.length - shown.length;
  let joined = shown.join(', ');
  if (extra > 0) joined += ` (+${extra}项)`;
  if (joined.length > maxChars) joined = `${joined.slice(0, maxChars)}…`;
  return joined;
}

function attachTrailingTools(turns, pendingTools, at) {
  if (!pendingTools.length) return;
  const summary = compactToolsList(pendingTools);
  if (!summary) return;
  const last = turns[turns.length - 1];
  if (last && last.role === 'assistant' && !last.tools) {
    last.tools = summary;
  } else {
    turns.push({ role: 'assistant', text: '（仅执行工具调用）', at, tools: summary });
  }
}

function cleanAgyUserContent(raw) {
  const s = String(raw || '');
  // 优先提取所有 <USER_REQUEST>...</USER_REQUEST> 块（剥离时间戳、模型切换、上下文摘要等系统 XML 壳）
  const matches = [...s.matchAll(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/g)]
    .map((m) => m[1].trim())
    .filter(Boolean);
  if (matches.length) return matches.join('\n\n');
  return s
    .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/g, '')
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, '')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/g, '')
    .trim();
}

function resolveAgyTranscript(cfg, id, preferredSource = '') {
  const home = os.homedir();
  const cliDir = path.join(home, '.gemini', 'antigravity-cli', 'brain');
  const desktopDir = cfg?.agy?.desktopBrainDir || path.join(home, '.gemini', 'antigravity', 'brain');
  let dirs;
  if (Array.isArray(cfg?.agy?.brainDirs) && cfg.agy.brainDirs.length) {
    dirs = [...cfg.agy.brainDirs];
    if (cfg?.agy?.desktopBrainDir && !dirs.includes(cfg.agy.desktopBrainDir)) {
      dirs.push(cfg.agy.desktopBrainDir);
    }
  } else if (preferredSource === 'desktop') {
    dirs = [desktopDir, cliDir];
  } else {
    dirs = [cliDir, desktopDir];
  }
  for (const base of dirs) {
    if (!base) continue;
    const f = path.join(base, String(id), '.system_generated', 'logs', 'transcript.jsonl');
    if (fs.existsSync(f)) return f;
  }
  return null;
}

function listAgyArtifacts(transcriptFile) {
  try {
    // transcriptFile = <brain>/<uuid>/.system_generated/logs/transcript.jsonl
    const convDir = path.resolve(path.dirname(transcriptFile), '..', '..');
    if (!fs.existsSync(convDir)) return [];
    const entries = fs.readdirSync(convDir, { withFileTypes: true });
    const files = [];
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      if (!ent.name.toLowerCase().endsWith('.md')) continue;
      const abs = path.join(convDir, ent.name);
      try {
        const st = fs.statSync(abs);
        files.push({ abs, mtime: st.mtimeMs });
      } catch {}
    }
    files.sort((a, b) => b.mtime - a.mtime);
    return files.slice(0, 10).map((x) => x.abs);
  } catch {
    return [];
  }
}

function readFullCheckpointContent(transcriptFile, stepIndex) {
  try {
    const fullFile = path.join(path.dirname(transcriptFile), 'transcript_full.jsonl');
    if (!fs.existsSync(fullFile)) return '';
    const text = readTailUtf8(fullFile, FULL_CHECKPOINT_SCAN_BYTES);
    const lines = text.split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (!line.startsWith('{') || !line.includes('CHECKPOINT')) continue;
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        continue;
      }
      if (o.type === 'CHECKPOINT' && (stepIndex === undefined || o.step_index === stepIndex)) {
        const c = typeof o.content === 'string' ? o.content.trim() : '';
        if (c) return c;
      }
    }
  } catch {}
  return '';
}

function buildSchemaMismatchError(engineLabel, fileBytes, observedKeys) {
  const kb = (fileBytes / 1024).toFixed(1);
  const keyText = observedKeys.length ? observedKeys.slice(0, 12).join(', ') : '(无)';
  return `检测到 ${engineLabel} 转录文件非空（${kb} KB）但解析出 0 条对话，疑似引擎升级导致日志格式变更（观测字段：${keyText}）`;
}

function readAgyDetailed(file, { includeTools = false, maxBytes = CC_TAIL_BYTES } = {}) {
  const st = fs.statSync(file);
  const text = readTailUtf8(file, maxBytes);
  const turns = [];
  let pendingTools = [];
  let lastToolAt;
  let latestContextSummary = '';
  let latestSummaryTurnIndex = -1;
  let latestCheckpointMeta = null;
  let jsonLines = 0;
  const observedKeysSet = new Set();

  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    jsonLines++;
    if (jsonLines <= 5 && o && typeof o === 'object') {
      for (const k of Object.keys(o)) observedKeysSet.add(k);
    }
    if (o.type === 'CHECKPOINT') {
      const rawContent = typeof o.content === 'string' ? o.content.trim() : '';
      if (rawContent) {
        if (includeTools && pendingTools.length) {
          attachTrailingTools(turns, pendingTools, lastToolAt);
          pendingTools = [];
        }
        latestContextSummary = rawContent;
        latestSummaryTurnIndex = turns.length;
        latestCheckpointMeta = {
          stepIndex: o.step_index,
          truncated: Array.isArray(o.truncated_fields) && o.truncated_fields.includes('content'),
        };
      }
    } else if (o.type === 'USER_INPUT') {
      // 仅在 USER_INPUT 中提取官方 <CONTEXT_SUMMARY>，绝不从 PLANNER_RESPONSE 正文误匹配
      const rawContent = typeof o.content === 'string' ? o.content : '';
      if (rawContent.includes('<CONTEXT_SUMMARY>')) {
        const matches = [...rawContent.matchAll(/<CONTEXT_SUMMARY>\s*([\s\S]*?)\s*<\/CONTEXT_SUMMARY>/g)];
        if (matches.length) {
          const picked = matches[matches.length - 1][1].trim();
          if (picked) {
            if (includeTools && pendingTools.length) {
              attachTrailingTools(turns, pendingTools, lastToolAt);
              pendingTools = [];
            }
            latestContextSummary = picked;
            latestSummaryTurnIndex = turns.length;
            latestCheckpointMeta = null;
          }
        }
      }
      if (o.source === 'USER_EXPLICIT') {
        const t = cleanAgyUserContent(rawContent);
        if (t) {
          if (includeTools && pendingTools.length) {
            attachTrailingTools(turns, pendingTools, lastToolAt);
            pendingTools = [];
          }
          turns.push({ role: 'user', text: t, at: o.created_at });
        }
      }
    } else if (o.type === 'PLANNER_RESPONSE') {
      const hasTools = Array.isArray(o.tool_calls) && o.tool_calls.length > 0;
      if (includeTools && hasTools) {
        for (const tc of o.tool_calls) {
          pendingTools.push(summarizeToolCall(tc?.name, tc?.args));
        }
        lastToolAt = o.created_at;
      }
      const t = typeof o.content === 'string' ? o.content.trim() : '';
      // 跳过只含 thinking 或工具调用中间态的步骤，只收最终面向用户的正文回复
      if (t && !hasTools) {
        const tools = includeTools ? compactToolsList(pendingTools) : '';
        pendingTools = [];
        turns.push({ role: 'assistant', text: t, at: o.created_at, ...(tools ? { tools } : {}) });
      }
    }
  }
  if (includeTools && pendingTools.length) attachTrailingTools(turns, pendingTools, lastToolAt);

  // 若最新的官方 CHECKPOINT 在精简版中被截断，精准回读 transcript_full.jsonl 对应单行拿回 100% 完整原装摘要
  if (latestCheckpointMeta?.truncated) {
    const fullCp = readFullCheckpointContent(file, latestCheckpointMeta.stepIndex);
    if (fullCp && fullCp.length > latestContextSummary.length) {
      latestContextSummary = fullCp;
    }
  }

  const schemaMismatch = st.size > SCHEMA_MISMATCH_MIN_BYTES && jsonLines > 0 && turns.length === 0;
  return {
    turns,
    latestContextSummary,
    latestSummaryTurnIndex,
    artifactPaths: listAgyArtifacts(file),
    schemaMismatch,
    fileBytes: st.size,
    observedKeys: [...observedKeysSet],
  };
}

function readAgyAll(file, opts = {}) {
  return readAgyDetailed(file, opts).turns;
}

function readCcDetailed(file, { includeTools = false, maxBytes = CC_TAIL_BYTES } = {}) {
  const st = fs.statSync(file);
  const text = readTailUtf8(file, maxBytes);
  const turns = [];
  let pendingTools = [];
  let lastToolAt;
  let latestContextSummary = '';
  let latestSummaryTurnIndex = -1;
  let jsonLines = 0;
  const observedKeysSet = new Set();

  for (const line of text.split('\n')) {
    if (!line.startsWith('{')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    jsonLines++;
    if (jsonLines <= 5 && o && typeof o === 'object') {
      for (const k of Object.keys(o)) observedKeysSet.add(k);
    }
    if (o.type === 'user' && o.message?.role === 'user') {
      const t = textOf(o.message.content);
      if (o.isCompactSummary && t) {
        if (includeTools && pendingTools.length) {
          attachTrailingTools(turns, pendingTools, lastToolAt);
          pendingTools = [];
        }
        latestContextSummary = t;
        latestSummaryTurnIndex = turns.length;
        continue;
      }
      if (t && !t.startsWith('<')) {
        if (includeTools && pendingTools.length) {
          attachTrailingTools(turns, pendingTools, lastToolAt);
          pendingTools = [];
        }
        turns.push({ role: 'user', text: t, at: o.timestamp });
      }
    } else if (o.type === 'assistant' && o.message?.role === 'assistant') {
      const content = o.message.content;
      if (includeTools && Array.isArray(content)) {
        for (const b of content) {
          if (b && b.type === 'tool_use') {
            pendingTools.push(summarizeToolCall(b.name, b.input));
            lastToolAt = o.timestamp;
          }
        }
      }
      const t = textOf(content);
      if (t) {
        const tools = includeTools ? compactToolsList(pendingTools) : '';
        pendingTools = [];
        turns.push({ role: 'assistant', text: t, at: o.timestamp, ...(tools ? { tools } : {}) });
      }
    }
  }
  if (includeTools && pendingTools.length) attachTrailingTools(turns, pendingTools, lastToolAt);
  const schemaMismatch = st.size > SCHEMA_MISMATCH_MIN_BYTES && jsonLines > 0 && turns.length === 0;
  return {
    turns,
    latestContextSummary,
    latestSummaryTurnIndex,
    schemaMismatch,
    fileBytes: st.size,
    observedKeys: [...observedKeysSet],
  };
}

function readCcAll(file, opts = {}) {
  return readCcDetailed(file, opts).turns;
}

function readDshAll(file, { includeTools = false } = {}) {
  const st = fs.statSync(file);
  if (st.size > 64 * 1024 * 1024) throw new Error('会话文件过大（>64MB），暂不支持截尾读取');
  const r = decodeAll(file);
  const turns = [];
  let pendingTools = [];
  let lastToolAt;
  for (const line of r.text.split('\n')) {
    if (!line.startsWith('{')) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (includeTools && o.type === 'tool/call') {
      pendingTools.push(summarizeToolCall(o.data?.name, o.data?.arguments));
      lastToolAt = o.time;
      continue;
    }
    // dsh 的 user/message 正文在 data.content；assistant/message 在 data.message.content
    const t = textOf(o.data?.message?.content) || textOf(o.data?.content);
    if (!t) continue;
    if (o.type === 'user/message') {
      if (includeTools && pendingTools.length) {
        attachTrailingTools(turns, pendingTools, lastToolAt);
        pendingTools = [];
      }
      turns.push({ role: 'user', text: t, at: o.time });
    } else if (o.type === 'assistant/message') {
      const tools = includeTools ? compactToolsList(pendingTools) : '';
      pendingTools = [];
      turns.push({ role: 'assistant', text: t, at: o.time, ...(tools ? { tools } : {}) });
    }
  }
  if (includeTools && pendingTools.length) attachTrailingTools(turns, pendingTools, lastToolAt);
  return turns;
}

/** 按关键词过滤全部轮次，保留最近命中的轮次及紧邻问答配对 */
function filterTurnsByQuery(allTurns, query, limit) {
  const tokens = String(query || '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (!tokens.length) {
    return { turns: allTurns.slice(-limit), totalTurns: allTurns.length };
  }
  const hitIndices = [];
  for (let i = 0; i < allTurns.length; i++) {
    const t = allTurns[i];
    const hay = `${t.text || ''} ${t.tools || ''}`.toLowerCase();
    if (tokens.every((tk) => hay.includes(tk))) hitIndices.push(i);
  }
  const pickedHits = hitIndices.slice(-limit);
  const idxSet = new Set();
  for (const i of pickedHits) {
    idxSet.add(i);
    const cur = allTurns[i];
    if (cur.role === 'assistant' && i > 0 && allTurns[i - 1].role === 'user') {
      idxSet.add(i - 1);
    } else if (cur.role === 'user' && i + 1 < allTurns.length && allTurns[i + 1].role === 'assistant') {
      idxSet.add(i + 1);
    }
  }
  const sorted = [...idxSet].sort((a, b) => a - b);
  const turns = sorted.map((i) => ({ ...allTurns[i], turnIndex: i + 1 }));
  return { turns, totalTurns: allTurns.length, matchedTotal: hitIndices.length };
}

const CODEX_SKIP_PREFIXES = [
  '<environment_context>',
  '<AGENTS.md>',
  '<INSTRUCTIONS>',
  '<permissions',
  '<skills_instructions>',
  '<multi_agent_',
  '<user_instructions>',
];

function extractCodexContent(content) {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && (b.type === 'input_text' || b.type === 'output_text' || b.type === 'text') && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim();
}

// Keep one end offset even if Codex appends more events while we scan.
// Only ordinary tails grow. Search and full reads already have explicit budgets.
function readCodexDetailed(file, { includeTools, maxBytes, expandTo = maxBytes }) {
  const fd = fs.openSync(file, 'r');
  try {
    const fileBytes = fs.fstatSync(fd).size;
    const cap = Math.min(fileBytes, Math.floor(expandTo));
    let buf = Buffer.alloc(0);
    let size = Math.min(cap, Math.floor(maxBytes));
    for (;;) {
      const next = Buffer.allocUnsafe(size);
      const extra = size - buf.length;
      if (extra && fs.readSync(fd, next, 0, extra, fileBytes - size) !== extra) {
        return { ok: false, error: 'Codex 转录读取不完整，请稍后重试。' };
      }
      buf.copy(next, extra);
      buf = next;
      const result = parseCodexWindow(buf.toString('utf8'), includeTools);
      if (result.turns.length) return { ok: true, turns: result.turns };
      if (size < cap) {
        size = Math.min(cap, size * 2);
        continue;
      }
      if (size < fileBytes) {
        return {
          ok: false, code: 'HISTORY_WINDOW_EXHAUSTED', fileBytes, windowBytes: size,
          error: `Codex 转录末尾 ${size} 字节内未找到对话，前面仍有未读取的记录。`,
        };
      }
      const { observedKeys, hasUnknown } = result;
      if (fileBytes >= SCHEMA_MISMATCH_MIN_BYTES && hasUnknown) {
        return {
          ok: false, schemaMismatch: true, fileBytes, observedKeys,
          error: buildSchemaMismatchError('codex', fileBytes, observedKeys),
        };
      }
      if (fileBytes >= SCHEMA_MISMATCH_MIN_BYTES) {
        return { ok: false, code: 'HISTORY_NO_DIALOGUE', fileBytes, error: 'Codex 转录中尚无可读的对话消息。' };
      }
      return { ok: true, turns: [] };
    }
  } finally {
    fs.closeSync(fd);
  }
}

const CODEX_NON_DIALOGUE = new Set([
  'session_meta', 'turn_context', 'token_usage_record', 'thread_settings_applied', 'world_state', 'compacted',
  'response_item:reasoning', 'response_item:function_call', 'response_item:function_call_output',
  'response_item:custom_tool_call', 'response_item:custom_tool_call_output', 'response_item:web_search_call',
  'event_msg:token_count', 'event_msg:task_started', 'event_msg:task_complete', 'event_msg:turn_aborted',
  'event_msg:item_started', 'event_msg:item_completed', 'event_msg:agent_reasoning', 'event_msg:exec_command_end',
]);

function parseCodexWindow(text, includeTools) {
  let hasUnknown = false;
  const responseTurns = [];
  const eventTurns = [];
  let pendingTools = [];
  let lastToolAt = null;
  const observedKeys = new Set();

  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      hasUnknown = true;
      continue;
    }
    if (!o || typeof o !== 'object') {
      hasUnknown = true;
      continue;
    }
    if (observedKeys.size < 24) {
      if (o.type) observedKeys.add(`type:${o.type}`);
      if (o.payload?.type) observedKeys.add(`payload.type:${o.payload.type}`);
    }
    const at = o.timestamp || null;
    const pl = o.payload && typeof o.payload === 'object' ? o.payload : {};
    const kind = o.type === 'response_item' || o.type === 'event_msg' ? `${o.type}:${pl.type}` : o.type;
    if (kind === 'response_item:message') {
      if (!['user', 'assistant', 'developer', 'system'].includes(pl.role)) hasUnknown = true;
    } else if (kind === 'event_msg:user_message' || kind === 'event_msg:agent_message') {
      if (typeof pl.message !== 'string') hasUnknown = true;
    } else if (!CODEX_NON_DIALOGUE.has(kind)) {
      hasUnknown = true;
    }

    if (o.type === 'response_item') {
      if (pl.type === 'message' && pl.role === 'user') {
        const t = extractCodexContent(pl.content);
        if (!t) hasUnknown = true;
        if (!t || CODEX_SKIP_PREFIXES.some((p) => t.startsWith(p))) continue;
        if (includeTools && pendingTools.length) {
          attachTrailingTools(responseTurns, pendingTools, lastToolAt);
          pendingTools = [];
          lastToolAt = null;
        }
        responseTurns.push({ role: 'user', text: t, at });
      } else if (pl.type === 'message' && pl.role === 'assistant') {
        const t = extractCodexContent(pl.content);
        if (!t) hasUnknown = true;
        if (!t) continue;
        const turn = { role: 'assistant', text: t, at };
        if (includeTools && pendingTools.length) {
          const summary = compactToolsList(pendingTools);
          if (summary) turn.tools = summary;
          pendingTools = [];
          lastToolAt = null;
        }
        responseTurns.push(turn);
      } else if (includeTools && (pl.type === 'function_call' || pl.type === 'custom_tool_call')) {
        const label = summarizeToolCall(pl.name || pl.tool || 'tool', pl.arguments ?? pl.input);
        if (label) {
          pendingTools.push(label);
          lastToolAt = at;
        }
      }
    } else if (o.type === 'event_msg') {
      if (pl.type === 'user_message' && typeof pl.message === 'string') {
        const t = pl.message.trim();
        if (t && !CODEX_SKIP_PREFIXES.some((p) => t.startsWith(p))) {
          eventTurns.push({ role: 'user', text: t, at });
        }
      } else if (pl.type === 'agent_message' && typeof pl.message === 'string') {
        const t = pl.message.trim();
        if (t) eventTurns.push({ role: 'assistant', text: t, at });
      }
    }
  }
  // A tool-only placeholder must not hide an event_msg fallback or stop expansion.
  const turns = responseTurns.length ? responseTurns : eventTurns;
  if (includeTools && pendingTools.length && turns.length) {
    attachTrailingTools(turns, pendingTools, lastToolAt);
  }
  return { turns, hasUnknown, observedKeys: [...observedKeys] };
}

function readOpenCodeDetailed(dbPath, sessionId, { includeTools = false } = {}) {
  if (!dbPath || !fs.existsSync(dbPath)) {
    return { ok: false, error: '找不到 OpenCode 数据库（opencode.db）' };
  }
  const mod = getSqliteSync();
  if (!mod?.DatabaseSync) {
    return { ok: false, error: '当前 Node 运行时不支持内置 node:sqlite' };
  }
  let realPath;
  try {
    realPath = fs.realpathSync(dbPath);
  } catch (e) {
    return { ok: false, error: e.message };
  }
  let db = null;
  try {
    const uri = 'file:///' + realPath.replace(/\\/g, '/') + '?mode=ro&immutable=1';
    db = new mod.DatabaseSync(uri, { readOnly: true });
    const msgRows = db
      .prepare('SELECT id, time_created, data FROM "message" WHERE session_id = ? ORDER BY time_created ASC, id ASC')
      .all(String(sessionId));
    const partRows = db
      .prepare('SELECT id, message_id, time_created, data FROM "part" WHERE session_id = ? ORDER BY time_created ASC, id ASC')
      .all(String(sessionId));

    const partsByMsg = new Map();
    for (const pr of partRows) {
      let pd = null;
      try {
        pd = JSON.parse(pr.data);
      } catch {
        continue;
      }
      if (!partsByMsg.has(pr.message_id)) partsByMsg.set(pr.message_id, []);
      partsByMsg.get(pr.message_id).push(pd);
    }

    const turns = [];
    let pendingTools = [];
    let lastToolAt = null;
    const observedKeys = new Set();

    for (const mr of msgRows) {
      let md = null;
      try {
        md = JSON.parse(mr.data);
      } catch {
        continue;
      }
      if (observedKeys.size < 24 && md?.role) observedKeys.add(`role:${md.role}`);
      const role = md?.role === 'user' ? 'user' : md?.role === 'assistant' ? 'assistant' : '';
      if (!role) continue;
      const at = mr.time_created ? new Date(Number(mr.time_created)).toISOString() : null;
      const parts = partsByMsg.get(mr.id) || [];
      const texts = [];
      for (const p of parts) {
        if (observedKeys.size < 24 && p?.type) observedKeys.add(`part:${p.type}`);
        if (p?.type === 'text' && typeof p.text === 'string' && p.text.trim()) {
          texts.push(p.text.trim());
        } else if (includeTools && p?.type === 'tool') {
          const inp = p.state?.input && typeof p.state.input === 'object' ? p.state.input : { description: p.state?.title || '' };
          const label = summarizeToolCall(p.tool || 'tool', inp);
          if (label) {
            pendingTools.push(label);
            lastToolAt = at;
          }
        }
      }
      const joined = texts.join('\n').trim();
      if (role === 'user') {
        if (includeTools && pendingTools.length) {
          attachTrailingTools(turns, pendingTools, lastToolAt);
          pendingTools = [];
          lastToolAt = null;
        }
        if (joined) turns.push({ role: 'user', text: joined, at });
      } else {
        if (!joined) continue;
        const turn = { role: 'assistant', text: joined, at };
        if (includeTools && pendingTools.length) {
          const summary = compactToolsList(pendingTools);
          if (summary) turn.tools = summary;
          pendingTools = [];
          lastToolAt = null;
        }
        turns.push(turn);
      }
    }
    if (includeTools && pendingTools.length) {
      attachTrailingTools(turns, pendingTools, lastToolAt);
    }

    const schemaMismatch = msgRows.length > 0 && turns.length === 0;
    return {
      ok: true,
      turns,
      fileBytes: fs.statSync(realPath).size,
      schemaMismatch,
      observedKeys: [...observedKeys],
      sourceFile: realPath,
    };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    try {
      if (db) db.close();
    } catch {}
  }
}

/**
 * @param {object} cfg 完整配置
 * @param {object} item {harness, id, cwd, workspace}
 * @param {number} limit 返回条数上限
 * @param {object} [opts] { includeTools?: boolean, query?: string }
 * @returns {{ok:true, turns:Array, totalTurns?:number, matchedTotal?:number}|{ok:false, error:string}}
 */
export function readSessionTail(cfg, item, limit = MAX_TURNS, opts = {}) {
  const hid = item.harness;
  const includeTools = Boolean(opts?.includeTools);
  const query = String(opts?.query || '').trim();
  const maxBytes = query ? CC_SEARCH_BYTES : CC_TAIL_BYTES;
  try {
    let allTurns;
    if (hid === 'cc') {
      const file = findCcTranscriptFile(cfg.cc, item);
      if (!file) return { ok: false, error: '找不到转录文件' };
      const detailed = readCcDetailed(file, { includeTools, maxBytes });
      if (detailed.schemaMismatch) {
        return {
          ok: false,
          schemaMismatch: true,
          fileBytes: detailed.fileBytes,
          observedKeys: detailed.observedKeys,
          error: buildSchemaMismatchError('cc', detailed.fileBytes, detailed.observedKeys),
        };
      }
      allTurns = detailed.turns;
    } else if (hid === 'dsh') {
      if (!item.workspace) return { ok: false, error: '这条会话没记录工作区' };
      const file = path.join(cfg.dsh.sessionsDir, item.workspace, item.id, 'session.v4.jsonl.zstd');
      if (!fs.existsSync(file)) return { ok: false, error: '找不到转录文件' };
      allTurns = readDshAll(file, { includeTools });
    } else if (hid === 'agy') {
      const file = resolveAgyTranscript(cfg, item.id, item.source);
      if (!file) return { ok: false, error: '找不到 agy 本地转录文件（transcript.jsonl）' };
      const detailed = readAgyDetailed(file, { includeTools, maxBytes });
      if (detailed.schemaMismatch) {
        return {
          ok: false,
          schemaMismatch: true,
          fileBytes: detailed.fileBytes,
          observedKeys: detailed.observedKeys,
          error: buildSchemaMismatchError('agy', detailed.fileBytes, detailed.observedKeys),
        };
      }
      allTurns = detailed.turns;
    } else if (hid === 'codex') {
      const file = item.file && fs.existsSync(item.file) ? item.file : findRolloutFile(cfg.codex, item.id);
      if (!file) return { ok: false, error: '找不到 codex 本地转录文件（rollout-*.jsonl）' };
      const detailed = readCodexDetailed(file, { includeTools, maxBytes, expandTo: CC_SEARCH_BYTES });
      if (!detailed.ok) return detailed;
      allTurns = detailed.turns;
    } else if (hid === 'opencode') {
      const dbPath = resolveOpenCodeDbPath(cfg.opencode);
      const detailed = readOpenCodeDetailed(dbPath, item.id, { includeTools });
      if (!detailed.ok) return { ok: false, error: detailed.error };
      if (detailed.schemaMismatch) {
        return {
          ok: false,
          schemaMismatch: true,
          fileBytes: detailed.fileBytes,
          observedKeys: detailed.observedKeys,
          error: buildSchemaMismatchError('opencode', detailed.fileBytes, detailed.observedKeys),
        };
      }
      allTurns = detailed.turns;
    } else {
      return { ok: false, error: `${hid} 暂不支持读取转录` };
    }
    const res = filterTurnsByQuery(allTurns, query, limit);
    return { ok: true, ...res };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/**
 * 无损全量清洗读取会话转录（用于跨会话分支接力与回家同步交接文档）。
 * 严格剥离 thinking / XML 系统壳 / 原始工具 stdout，保留完整问答与精简工具轨迹。
 * @param {object} cfg
 * @param {object} item { harness, id, cwd?, workspace?, source? }
 * @param {object} [opts] { maxBytes?: number, includeTools?: boolean }
 */
export function readFullTranscript(cfg, item, opts = {}) {
  const hid = item?.harness;
  const includeTools = opts?.includeTools !== false;
  const maxBytes = Number(opts?.maxBytes) > 0 ? Number(opts.maxBytes) : FULL_TRANSCRIPT_BYTES;
  try {
    let turns = [];
    let latestContextSummary = '';
    let latestSummaryTurnIndex = -1;
    let artifactPaths = [];
    let sourceFile = null;

    if (hid === 'cc') {
      const file = findCcTranscriptFile(cfg.cc, item);
      if (!file) return { ok: false, error: '找不到转录文件' };
      sourceFile = file;
      const detailed = readCcDetailed(file, { includeTools, maxBytes });
      if (detailed.schemaMismatch) {
        return {
          ok: false,
          schemaMismatch: true,
          fileBytes: detailed.fileBytes,
          observedKeys: detailed.observedKeys,
          error: buildSchemaMismatchError('cc', detailed.fileBytes, detailed.observedKeys),
        };
      }
      turns = detailed.turns;
      latestContextSummary = detailed.latestContextSummary;
      latestSummaryTurnIndex = detailed.latestSummaryTurnIndex;
    } else if (hid === 'dsh') {
      if (!item.workspace) return { ok: false, error: '这条会话没记录工作区' };
      const file = path.join(cfg.dsh.sessionsDir, item.workspace, item.id, 'session.v4.jsonl.zstd');
      if (!fs.existsSync(file)) return { ok: false, error: '找不到转录文件' };
      sourceFile = file;
      turns = readDshAll(file, { includeTools });
    } else if (hid === 'agy') {
      const file = resolveAgyTranscript(cfg, item.id, item.source);
      if (!file) return { ok: false, error: '找不到 agy 本地转录文件（transcript.jsonl）' };
      sourceFile = file;
      const detailed = readAgyDetailed(file, { includeTools, maxBytes });
      if (detailed.schemaMismatch) {
        return {
          ok: false,
          schemaMismatch: true,
          fileBytes: detailed.fileBytes,
          observedKeys: detailed.observedKeys,
          error: buildSchemaMismatchError('agy', detailed.fileBytes, detailed.observedKeys),
        };
      }
      turns = detailed.turns;
      latestContextSummary = detailed.latestContextSummary;
      latestSummaryTurnIndex = detailed.latestSummaryTurnIndex;
      artifactPaths = detailed.artifactPaths;
    } else if (hid === 'codex') {
      const file = item.file && fs.existsSync(item.file) ? item.file : findRolloutFile(cfg.codex, item.id);
      if (!file) return { ok: false, error: '找不到 codex 本地转录文件（rollout-*.jsonl）' };
      sourceFile = file;
      const detailed = readCodexDetailed(file, { includeTools, maxBytes });
      if (!detailed.ok) return detailed;
      turns = detailed.turns;
    } else if (hid === 'opencode') {
      const dbPath = resolveOpenCodeDbPath(cfg.opencode);
      const detailed = readOpenCodeDetailed(dbPath, item.id, { includeTools });
      if (!detailed.ok) return { ok: false, error: detailed.error };
      if (detailed.schemaMismatch) {
        return {
          ok: false,
          schemaMismatch: true,
          fileBytes: detailed.fileBytes,
          observedKeys: detailed.observedKeys,
          error: buildSchemaMismatchError('opencode', detailed.fileBytes, detailed.observedKeys),
        };
      }
      sourceFile = detailed.sourceFile;
      turns = detailed.turns;
    } else {
      return { ok: false, error: `${hid} 暂不支持全量读取` };
    }

    let totalChars = 0;
    for (const t of turns) {
      totalChars += (t.text ? t.text.length : 0) + (t.tools ? t.tools.length : 0);
    }
    return {
      ok: true,
      turns,
      totalTurns: turns.length,
      latestContextSummary,
      latestSummaryTurnIndex,
      artifactPaths,
      totalChars,
      sourceFile,
    };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}
