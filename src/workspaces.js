// 读取 DSH 桌面版的工作区清单（只读）。
// 注意：这个文件只用于「名字 → 路径」的解析；
// 它里面的 sessionIds 才是 UI 的分组依据，跟 cwd 无关。
import fs from 'node:fs';
import path from 'node:path';
import { DSH_WORKSPACE_PATH as WS_PATH } from './config.js';

export function listWorkspaces() {
  try {
    const j = JSON.parse(fs.readFileSync(WS_PATH, 'utf8'));
    const out = [];
    for (const [id, w] of Object.entries(j.tables?.workspaces || {})) {
      if (w?.path) out.push({ id, path: w.path, title: w.title || w.path });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * @returns {{ok:true, path:string, title:string|null, registered:boolean} | {ok:false, choices:string[]}}
 */
export function resolveWorkspace(arg) {
  const text = String(arg || '').trim().replace(/^"|"$/g, '');
  if (!text) return { ok: false, choices: [] };

  const ws = listWorkspaces();
  const byTitle = ws.find((w) => w.title.toLowerCase() === text.toLowerCase());
  if (byTitle) return { ok: true, path: byTitle.path, title: byTitle.title, registered: true };

  const norm = (s) => s.replace(/[\\/]+$/, '').toLowerCase();
  const byPath = ws.find((w) => norm(w.path) === norm(text));
  if (byPath) return { ok: true, path: byPath.path, title: byPath.title, registered: true };

  if (fs.existsSync(text) && fs.statSync(text).isDirectory()) {
    return { ok: true, path: text, title: null, registered: false };
  }

  // 只写一段名字（没有分隔符）时，再猜一次 D:\<name>
  if (!/[\\/]/.test(text)) {
    const guess = path.join('D:\\', text);
    if (fs.existsSync(guess) && fs.statSync(guess).isDirectory()) {
      return { ok: true, path: guess, title: null, registered: false };
    }
  }
  return { ok: false, choices: ws.map((w) => w.title) };
}
