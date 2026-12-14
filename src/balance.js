// 查 DeepSeek API 余额 + Antigravity (agy) 账号配额：
// 仅允许将明确配置给官方 DeepSeek 的令牌用于其固定余额接口。
// Antigravity 配额通过官方 `agy usage` 命令读取（5 分钟缓存）。
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { killTree, collect } from './harnesses/spawn-util.js';
import { tr } from './i18n.js';

const BALANCE_URL = 'https://api.deepseek.com/user/balance';
let dsCache = null;
let agyCache = { at: 0, data: null };
let agyInflight = null;
const AGY_CACHE_TTL_MS = 5 * 60 * 1000;
const AGY_USAGE_TIMEOUT_MS = 55000;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function fmtLocalReset(iso) {
  if (!iso) return '';
  const ms = Date.parse(String(iso));
  if (Number.isNaN(ms) || ms <= 86400000) return ''; // 1970-01-01 表示窗口尚未触发
  const d = new Date(ms);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function parseAgyUsageOutput(raw) {
  const groups = new Map();
  for (const line of String(raw || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const cols = trimmed.split('\t').map((s) => s.trim());
    if (cols.length < 3) continue;
    const [group, metric, pctStr, resetIso = ''] = cols;
    if (!group || !/%$/.test(pctStr)) continue;
    const pct = parseFloat(pctStr.replace('%', ''));
    if (!Number.isFinite(pct)) continue;
    if (!groups.has(group)) {
      groups.set(group, { group, items: [] });
    }
    const resetLocal = fmtLocalReset(resetIso);
    const kind = /five\s*hour|5\s*h/i.test(metric)
      ? '5h'
      : /week/i.test(metric)
        ? 'weekly'
        : metric;
    groups.get(group).items.push({
      metric,
      kind,
      remainingPct: pct,
      remainingText: `${pct}%`,
      resetIso: resetLocal ? resetIso : null,
      resetLocal: resetLocal || null,
    });
  }
  return [...groups.values()];
}

export async function readBalance(cfg) {
  const b = cfg?.balance || {};
  if (b.enabled === false) return { ok: false, disabled: true, error: tr('balanceDisabled') };
  if ((b.endpoint ?? BALANCE_URL) !== BALANCE_URL) {
    return { ok: false, skipped: true, error: tr('balanceEndpoint') };
  }
  const home = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  let env;
  try {
    const json = fs.readFileSync(b.settingsPath || path.join(home, 'settings.json'), 'utf8');
    env = JSON.parse(json.replace(/^\uFEFF/, ''))?.env;
  } catch {
    // JSON parse errors can include private snippets of the settings file.
    return { ok: false, skipped: true, error: tr('keyRead') };
  }
  const base = env?.ANTHROPIC_BASE_URL;
  if (typeof base !== 'string' || !/^https:\/\/api\.deepseek\.com(?::443)?(?:\/anthropic)?\/?$/i.test(base.trim())) {
    return { ok: false, skipped: true, error: tr('balanceProvider') };
  }
  const key = env.ANTHROPIC_AUTH_TOKEN;
  if (typeof key !== 'string' || !key.trim() || /\s/.test(key)) {
    return { ok: false, skipped: true, error: tr('keyMissing') };
  }
  // Recheck the provider before using a cached result, including after a profile change.
  const account = createHash('sha256').update(key).digest('hex');
  if (dsCache?.account === account && Date.now() - dsCache.at < 60000) return dsCache.data;
  try {
    const res = await fetch(BALANCE_URL, {
      headers: { Authorization: 'Bearer ' + key },
      redirect: 'error',
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const j = await res.json();
    const info = j.balance_infos?.[0] || {};
    const data = {
      ok: true,
      available: !!j.is_available,
      currency: info.currency || 'CNY',
      total: info.total_balance,
      granted: info.granted_balance,
      topped: info.topped_up_balance,
    };
    dsCache = { at: Date.now(), data, account };
    return data;
  } catch {
    return { ok: false, error: tr('balanceNetwork') };
  }
}

export async function readAgyUsage(cfg, { force = false } = {}) {
  const agy = cfg?.agy || {};
  if (!agy.enabled || !agy.command) {
    return { ok: false, disabled: true, error: tr('agyOff') };
  }
  if (!force && agyCache.data && Date.now() - agyCache.at < AGY_CACHE_TTL_MS) {
    return agyCache.data;
  }
  if (!force && agyInflight) return agyInflight;

  const run = async () => {
    let child;
    try {
      child = spawn(agy.command, ['usage'], {
        cwd: agy.defaultCwd || process.cwd(),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      return { ok: false, error: tr('agyStart', { error: e.message }) };
    }

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, AGY_USAGE_TIMEOUT_MS);

    try {
      const { stdout, stderr, code } = await collect(child);
      clearTimeout(timer);
      if (timedOut) return { ok: false, error: tr('usageTimeout') };
      const combined = `${stderr}\n${stdout}`;
      if (/please sign in|not logged into antigravity|authentication required|timed out waiting for authentication/i.test(combined)) {
        return { ok: false, needLogin: true, error: tr('login') };
      }
      const pools = parseAgyUsageOutput(stdout);
      if (code !== 0 && !pools.length) {
        return { ok: false, error: stderr.trim() || tr('usageExit', { code }) };
      }
      if (!pools.length) {
        return { ok: false, error: tr('usageInvalid') };
      }
      const data = { ok: true, pools };
      agyCache = { at: Date.now(), data };
      return data;
    } catch (e) {
      clearTimeout(timer);
      return { ok: false, error: e.message || String(e) };
    }
  };

  agyInflight = run().finally(() => {
    agyInflight = null;
  });
  return agyInflight;
}

/** 并行查询 DeepSeek 余额与 Antigravity 额度（保持顶层 DeepSeek 字段向后兼容） */
export async function readAllBalances(cfg) {
  const [deepseek, agy] = await Promise.all([
    readBalance(cfg),
    cfg?.agy?.enabled ? readAgyUsage(cfg) : Promise.resolve({ ok: false, disabled: true, error: 'agy 未启用' }),
  ]);
  return {
    ...(deepseek.ok
      ? {
          ok: true,
          available: deepseek.available,
          currency: deepseek.currency,
          total: deepseek.total,
          granted: deepseek.granted,
          topped: deepseek.topped,
        }
      : {
          ok: Boolean(agy.ok),
          error: deepseek.error,
        }),
    deepseek,
    agy,
  };
}

export function formatBalanceReport(all) {
  const lines = [];
  const ds = all?.deepseek;
  const agy = all?.agy;

  if (ds?.ok) {
    lines.push(tr('credit', { total: ds.total, currency: ds.currency, granted: ds.granted, paid: ds.topped }));
  } else if (ds?.skipped) {
    lines.push(tr('balanceSkipped', { reason: ds.error }));
  } else if (ds && ds.error && !ds.disabled && ds.error !== '余额查询未启用') {
    lines.push(tr('creditError', { error: ds.error }));
  }

  if (agy?.ok && Array.isArray(agy.pools) && agy.pools.length) {
    lines.push(tr('quota'));
    for (const p of agy.pools) {
      const five = p.items.find((x) => x.kind === '5h');
      const week = p.items.find((x) => x.kind === 'weekly');
      const parts = [];
      if (five) parts.push(tr('fiveHours', { value: five.remainingText, reset: five.resetLocal ? tr('quotaReset', { at: five.resetLocal }) : '' }));
      if (week) parts.push(tr('weekly', { value: week.remainingText, reset: week.resetLocal ? tr('quotaReset', { at: week.resetLocal }) : '' }));
      if (!parts.length) {
        for (const it of p.items) {
          parts.push(`${it.metric} ${it.remainingText}${it.resetLocal ? `（${it.resetLocal}）` : ''}`);
        }
      }
      lines.push(tr('quotaGroup', { group: p.group, details: parts.join(' / ') }));
    }
  } else if (agy && !agy.disabled && agy.error) {
    lines.push(tr('quotaError', { error: agy.error }));
  }

  if (!lines.length) {
    return tr('unavailable', { error: ds?.error || agy?.error || tr('noQuery') });
  }
  return lines.join('\n');
}
