// 查 DeepSeek 余额：key 从 Claude Code 的 settings.json 读，不打印、不外传。
import fs from 'node:fs';

let cache = { at: 0, data: null };

export async function readBalance(cfg) {
  const b = cfg.balance || {};
  if (b.enabled === false) return { ok: false, error: '余额查询未启用' };
  if (cache.data && Date.now() - cache.at < 60000) return cache.data;

  let key;
  try {
    const s = JSON.parse(fs.readFileSync(b.settingsPath || 'D:\\ClaudeCLI\\settings.json', 'utf8'));
    key = s?.env?.ANTHROPIC_AUTH_TOKEN;
  } catch (e) {
    return { ok: false, error: `读不到 key：${e.message}` };
  }
  if (!key) return { ok: false, error: '没找到 key' };

  try {
    const res = await fetch(b.endpoint || 'https://api.deepseek.com/user/balance', {
      headers: { Authorization: `Bearer ${key}` },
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
    cache = { at: Date.now(), data };
    return data;
  } catch (e) {
    return { ok: false, error: e.message };
  }
}
