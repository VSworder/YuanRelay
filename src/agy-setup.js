// Local launcher helper. No HTTP API for installing or granting desktop access.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { ROOT } from './config.js';
import { listDesktopBrain, desktopWorkspace } from './harnesses/agy.js';

const name = 'yuanrelay-desktop';
const channels = { onebot: 'qq', telegram: 'tg', discord: 'dc', feishu: 'fs' };
const sha = s => createHash('sha256').update(s).digest('hex');
const json = v => JSON.stringify(v, null, 2) + '\n';
const object = v => v && typeof v === 'object' && !Array.isArray(v);
const fail = code => { throw Object.assign(new Error(code), { setup: code }); };
const exists = p => fs.lstatSync(p, { throwIfNoEntry: false });
const read = p => {
  const st = exists(p);
  if (!st) return null;
  if (!st.isFile() || st.isSymbolicLink()) fail('conflict');
  return fs.readFileSync(p, 'utf8');
};
function parse(raw, code) {
  if (raw == null) return {};
  try {
    const obj = JSON.parse(raw.replace(/^\uFEFF/, ''), (k, v) => {
      if (typeof v === 'number' && (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v)))) fail(code);
      return v;
    });
    if (object(obj)) return obj;
  } catch { /* Never print config fragments, even on a parse error. */ }
  fail(code);
}

// Compare the exact previous contents again immediately before each change.
function replace(file, before, after) {
  if (read(file) !== before) fail('changed');
  if (after == null) return fs.unlinkSync(file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (before == null) return fs.writeFileSync(file, after, { flag:'wx', mode:0o600, flush:true });
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, after, { flag:'wx', mode:0o600, flush:true });
    if (read(file) !== before) fail('changed');
    fs.renameSync(tmp, file);
  } finally { if (exists(tmp)) fs.unlinkSync(tmp); }
}

function commit(changes, backupDir) {
  const ops = changes.filter(([, a, b]) => a !== b);
  const done = [];
  if (!ops.length) return;
  fs.mkdirSync(backupDir, { recursive:true });
  for (const [file, before] of ops) {
    if (read(file) !== before) fail('changed');
    if (before != null) fs.writeFileSync(path.join(backupDir, sha(file).slice(0, 10) + '-' + path.basename(file)),
      before, { flag:'wx', mode:0o600, flush:true });
  }
  try {
    for (const op of ops) { replace(...op); done.push(op); }
  } catch (err) {
    let incomplete = false;
    for (const [file, before, after] of done.reverse()) {
      try { replace(file, after, before); } catch { incomplete = true; }
    }
    if (incomplete) fail('rollback');
    throw err;
  }
}

function choices(cfg, data) {
  const peers = new Set();
  for (const [key, prefix] of Object.entries(channels)) {
    const chan = cfg[key];
    if (chan?.enabled !== true || !Array.isArray(chan.allowUsers)) continue;
    const ids = chan.allowUsers.map(s => String(s).trim());
    for (const id of ids) if (id && !/[:*\s]/.test(id)) peers.add(prefix + ':u:' + id);
    if (ids.includes('*')) {
      const state = parse(read(path.join(data,'state.json')), 'state');
      for (const peer of Object.keys(state.peers || {}))
        if (peer.startsWith(prefix + ':u:') && /^[^:*\s]+$/.test(peer.slice(5))) peers.add(peer);
    }
  }
  return [...peers];
}

function pendingItems(data) {
  const dir = path.join(data, 'desktop-pending');
  if (!exists(dir)) return [];
  return fs.readdirSync(dir).filter(f => /^[0-9a-f-]{36}\.json$/i.test(f)).map(f => ({
    id:f.slice(0,-5), time:fs.statSync(path.join(dir,f)).mtime.toISOString(),
  }));
}

export async function manage(input, env = {}) {
  const root = env.root || ROOT;
  const folder = env.folder || path.join(os.homedir(),'.gemini','config');
  const exe = env.exe || path.join(process.env.LOCALAPPDATA || '', 'Programs','antigravity','resources','bin','language_server.exe');
  const data = path.join(root,'data');
  const local = path.join(root,'config.json');
  const globalFile = path.join(folder,'config.json');
  const parent = path.join(folder,'sidecars');
  const dir = path.join(parent,name);
  const manifest = path.join(dir,'sidecar.json');
  const script = path.join(root,'src','agy-sidecar.js');
  const receipt = path.join(data,'desktop-install.json');
  const backups = path.join(data,'desktop-backups');
  const action = input.action;
  if (!['status','apply','remove','disable','clear'].includes(action)) fail('invalid');
  const localText = read(local);
  const cfg = parse(localText,'config');
  if (cfg.agy !== undefined && !object(cfg.agy)) fail('config');
  const agy = cfg.agy || {};
  const opt = agy.desktopRelay ?? {};
  if (!object(opt) || (opt.grants !== undefined && !Array.isArray(opt.grants))) fail('config');
  const grants = (opt.grants || []).map(g => {
    if (![g?.peer,g?.workspace,g?.sessionId].every(x => typeof x === 'string')) fail('config');
    return {peer:g.peer,workspace:g.workspace,sessionId:g.sessionId};
  });
  const unsafe = [parent,dir,manifest].some(p => exists(p)?.isSymbolicLink());
  const hadDir = !!exists(dir);
  const old = unsafe ? null : read(manifest);
  const ownerText = read(receipt);
  const owner = parse(ownerText,'conflict');
  const globalText = read(globalFile);
  let globalCfg, invalidGlobal = false;
  try {
    globalCfg = parse(globalText,'global');
    if (globalCfg.sidecars !== undefined && !object(globalCfg.sidecars)) fail('global');
  } catch (e) {
    if (e.setup !== 'global') throw e;
    invalidGlobal = true;
    globalCfg = {};
  }
  const existing = globalCfg.sidecars?.[name];
  const owned = owner.v === 1 && owner.script === script && owner.manifest === manifest;
  const conflict = unsafe || invalidGlobal || (existing !== undefined && !object(existing)) ||
    (owned ? (old != null && sha(old) !== owner.hash) :
      Boolean(ownerText != null || existing !== undefined || exists(dir)));
  const definition = json({ command:process.execPath, args:[script], display_name:'YuanRelay',
    description:'Resume explicitly authorized desktop conversations from private chats.', restart_policy:'always' });
  const revision = sha(JSON.stringify([localText,globalText,old,ownerText]));
  const ready = owned && !conflict && old === definition && !!existing && existing.enabled !== false;
  const installed = owned || conflict;
  const app = fs.existsSync(exe) && fs.existsSync(script) && globalText != null;
  const engine = agy.enabled === true && agy.includeDesktop !== false;
  const peers = action === 'status' || action === 'apply' ? choices(cfg,data) : [];
  if (action === 'status') {
    const sessions = (await listDesktopBrain({ ...agy,includeDesktop:true }, new Set(), true))
      .filter(x=>x.cwd).sort((a,b)=>b.mtime-a.mtime)
      .map(x=>({ sessionId:x.id, workspace:x.cwd, title:String(x.title).replace(/\s+/g,' ').slice(0,90) }));
    return { ok:true, revision, installed, conflict, invalidGlobal, ready, app, engine,
      enabled:opt.enabled===true, grants, peers, sessions, pending:pendingItems(data), backups };
  }
  if (input.revision !== revision) fail('changed');
  if (localText == null) fail('config');
  if (conflict && action !== 'disable') fail('conflict');
  const ops = [];
  const enable = action === 'apply';
  let nextGrants = action === 'remove' || action === 'clear' ? [] : grants;
  if (enable) {
    if (!app) fail('app');
    if (!engine) fail('engine');
    if (!Array.isArray(input.grants) || !input.grants.length) fail('grant');
    const ids = new Set();
    nextGrants = [];
    for (const g of input.grants) {
      if (!peers.includes(g?.peer) || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(g.sessionId) ||
          typeof g.workspace !== 'string' || !path.isAbsolute(g.workspace)) fail('grant');
      const sessionId = String(g.sessionId);
      const workspace = await desktopWorkspace(agy, sessionId);
      if (!workspace || path.relative(workspace,g.workspace) !== '' ||
          !fs.existsSync(path.join(agy.desktopBrainDir || path.join(os.homedir(),'.gemini','antigravity','brain'),
            sessionId,'.system_generated','logs','transcript.jsonl'))) fail('workspace');
      const key = g.peer + '/' + sessionId;
      if (!ids.has(key)) nextGrants.push({ peer:g.peer, workspace, sessionId });
      ids.add(key);
    }
  }
  const localNew = { ...cfg, agy:{ ...agy, desktopRelay:{ ...opt, enabled:enable, grants:nextGrants } } };
  if (!enable) ops.push([local,localText,json(localNew)]);
  if (enable || (owned && !conflict)) {
    const sidecars = globalCfg.sidecars || {};
    if (action === 'remove' ? existing !== undefined : enable ? !ready : !!existing && existing.enabled !== false) {
      if (action === 'remove') delete sidecars[name];
      else sidecars[name] = { ...existing, enabled:enable };
      globalCfg.sidecars = sidecars;
      ops.push([globalFile,globalText,json(globalCfg)]);
    }
    if (enable) {
      ops.push([manifest,old,definition], [receipt,ownerText,json({ v:1, script, manifest, hash:sha(definition) })]);
    } else if (action === 'remove') {
      // Only clean an App-generated project that identifies itself as this Sidecar.
      const pid = existing?.projectId;
      if (typeof pid === 'string' && /^[a-f0-9-]{36}$/i.test(pid)) {
        const project = path.join(folder,'projects',pid+'.json');
        const raw = read(project);
        const obj = parse(raw,'global');
        if (obj.id === pid && obj.sidecar?.sidecarId === name &&
            !Object.values(sidecars).some(s=>s?.projectId===pid)) ops.push([project,raw,null]);
      }
      ops.push([manifest,old,null],[receipt,ownerText,null]);
    }
  }
  if (enable) ops.push([local,localText,json(localNew)]);
  if (read(local) !== localText || read(globalFile) !== globalText) fail('changed');
  const stamp = path.join(backups,new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID().slice(0,6));
  try {
    commit(ops,stamp);
  } catch (err) {
    if (!hadDir && exists(dir)?.isDirectory() && !fs.readdirSync(dir).length) fs.rmdirSync(dir);
    throw err;
  }
  if (action === 'remove' && owned && exists(dir)?.isDirectory() && !fs.readdirSync(dir).length) fs.rmdirSync(dir);
  return { ok:true, localOnly:conflict, action };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    let raw = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) raw += chunk;
    const result = await manage(JSON.parse(raw.replace(/^\uFEFF/,'')));
    process.stdout.write(JSON.stringify(result));
  } catch (e) {
    process.stdout.write(JSON.stringify({ok:false,error:e.setup || e.code || 'invalid'}));
    process.exitCode = 1;
  }
}
