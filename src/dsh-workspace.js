// 把新建的 DSH 会话登记进桌面版的 workspace 分组。
// 分组依据是 ~/.dsh/storages/workspace.json 里各 workspace 的 sessionIds 白名单（受 DSH_HOME 控制），
// 不登记的话会话会出现在 UI 的「未分组」里。
// ⚠ 桌面版运行时会同时写这个文件，登记前请先关掉桌面版。
import fs from 'node:fs';
import { DSH_WORKSPACE_PATH as WS_PATH } from './config.js';

const norm = (p) => String(p || '').replace(/[\\/]+$/, '').toLowerCase();

/**
 * @returns {{ok:true,id:string,title:string,already?:boolean} | {ok:false,reason:string}}
 */
export function registerSession(sessionId, cwd) {
  if (!sessionId || !cwd) return { ok: false, reason: 'missing sessionId/cwd' };

  let j;
  try {
    j = JSON.parse(fs.readFileSync(WS_PATH, 'utf8'));
  } catch (e) {
    return { ok: false, reason: 'read: ' + e.message };
  }

  const table = j.tables?.workspaces || {};
  const hit = Object.entries(table).find(([, w]) => norm(w?.path) === norm(cwd));
  if (!hit) return { ok: false, reason: 'no-workspace' };

  const [id, w] = hit;
  if (!Array.isArray(w.sessionIds)) w.sessionIds = [];
  if (w.sessionIds.includes(sessionId)) return { ok: true, id, title: w.title || w.path, already: true };

  w.sessionIds.push(sessionId);
  w.updatedAt = new Date().toISOString();

  try {
    fs.copyFileSync(WS_PATH, WS_PATH + '.bak');
    const tmp = WS_PATH + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(j, null, 2), 'utf8');
    fs.renameSync(tmp, WS_PATH);
  } catch (e) {
    return { ok: false, reason: 'write: ' + e.message };
  }
  return { ok: true, id, title: w.title || w.path };
}

/** 反向操作：登记测试会话用完后撤销（cleanup 用） */
export function unregisterSession(sessionId) {
  let j;
  try {
    j = JSON.parse(fs.readFileSync(WS_PATH, 'utf8'));
  } catch {
    return false;
  }
  let changed = false;
  for (const w of Object.values(j.tables?.workspaces || {})) {
    if (!Array.isArray(w.sessionIds)) continue;
    const i = w.sessionIds.indexOf(sessionId);
    if (i >= 0) {
      w.sessionIds.splice(i, 1);
      w.updatedAt = new Date().toISOString();
      changed = true;
    }
  }
  if (!changed) return false;
  fs.copyFileSync(WS_PATH, WS_PATH + '.bak');
  const tmp = WS_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(j, null, 2), 'utf8');
  fs.renameSync(tmp, WS_PATH);
  return true;
}
