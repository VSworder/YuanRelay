import { randomInt } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { tr } from './i18n.js';

const require = createRequire(import.meta.url);
const ttl = 120000;
// Avoid reissuing recent codes to a new prompt or after a refresh.
const recentCodes = new Set();
function nextCode() {
  let code;
  do { code = String(randomInt(10000)).padStart(4, '0'); } while (recentCodes.has(code));
  recentCodes.add(code);
  if (recentCodes.size > 128) recentCodes.delete(recentCodes.values().next().value);
  return code;
}
const script = fileURLToPath(new URL('./agy-card.ps1', import.meta.url));

export function decode(buf) {
  if (!Buffer.isBuffer(buf) || buf.length > 524288) throw Error('Unsupported summary');
  const fields = [];
  let pos = 0;
  function readInt() {
    let n = 0n;
    for (let shift = 0n; shift < 70n && pos < buf.length; shift += 7n) {
      const b = buf[pos++];
      n |= BigInt(b & 127) << shift;
      if (!(b & 128)) {
        if (n > 0xffffffffffffffffn) throw Error('Integer overflow');
        return n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : n;
      }
    }
    throw Error('Invalid integer');
  }
  while (pos < buf.length) {
    const tag = readInt();
    if (typeof tag !== 'number' || tag < 8 || tag > 0xffffffff || fields.length >= 4096)
      throw Error('Invalid tag');
    const id = Math.floor(tag / 8), wire = tag % 8;
    if (wire === 0) fields.push([id, readInt()]);
    else {
      const len = wire === 2 ? readInt() : wire === 1 ? 8 : wire === 5 ? 4 : -1;
      if (typeof len !== 'number' || len < 0 || len > buf.length - pos) throw Error('Invalid length');
      fields.push([id, buf.subarray(pos, pos + len)]);
      pos += len;
    }
  }
  return fields;
}

function field(buf, key) {
  const values = decode(buf).filter(([id]) => id === key);
  if (values.length !== 1) throw Error('Unknown App field');
  return values[0][1];
}

// Read the live WAL. A transcript alone does not establish an approval prompt.
export function waiting(file, item, call) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=100');
    const row = db.prepare('SELECT status,step_count,last_user_input_step_index,workspace_uris,raw_summary FROM conversation_summaries WHERE conversation_id=?').get(item.id);
    if (!row || row.status !== 'CASCADE_RUN_STATUS_RUNNING' || row.step_count !== call.step + 1 ||
        row.last_user_input_step_index !== call.user) return false;
    const dirs = JSON.parse(row.workspace_uris);
    if (!Array.isArray(dirs) || dirs.length !== 1 || !/^file:\/\/\//i.test(dirs[0]) ||
        path.relative(item.cwd, fileURLToPath(dirs[0].replace(/%3a/ig, ':')))) return false;
    const raw = Buffer.from(row.raw_summary);
    if (!decode(raw).some(([k]) => k === 8)) return false;
    const wait = field(raw, 8), detail = field(wait, 1);
    return field(wait, 2) === call.step && field(detail, 4) === 9 && detail.includes(Buffer.from(call.command));
  } finally { db.close(); }
}

const keyPattern = /^[\d.-]+(?:\/[\d.-]+){8}$/;
let windowOwner;

function worker() {
  const exe = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const child = spawn(exe, ['-NoProfile','-NonInteractive','-File',script],
    { windowsHide:true, stdio:['pipe','pipe','pipe'] });
  createInterface({input:child.stderr}).on('line', line => {
    if (/^review-[a-z]{1,16}$/.test(line)) console.warn('[desktop]', line);
  });
  const done = new Promise(resolve => {
    child.once('error', () => resolve(false));
    child.once('close', code => resolve(code === 0));
  });
  child.stdin.on('error', () => child.kill());
  return {child,done};
}

// Keep the original route inside the worker. Closing stdin also releases the
// route if Relay exits. A decision never opens a page or rebinds a stale card.
export async function openDesktop(req) {
  if (windowOwner) throw Error('Desktop already reserved');
  const {child,done} = worker();
  windowOwner = child;
  done.then(() => { if (windowOwner === child) windowOwner = null; });
  const timeout = setTimeout(() => child.kill(), 18000);
  let released;
  const release = () => released ??= (async () => {
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 10000);
    const ok = await done;
    clearTimeout(timer);
    if (!ok) console.warn('[desktop] could not verify prompt or restore page');
    return ok;
  })();
  try {
    const lines = createInterface({input:child.stdout});
    child.stdin.write(JSON.stringify({id:req.id, command:req.command, action:'probe', navigate:true})+'\n');
    const {value:key} = await lines[Symbol.asyncIterator]().next();
    if (!key || !keyPattern.test(key)) throw Error('No verified desktop prompt');
    return {key,release,alive:()=>!released && windowOwner === child};
  } catch (error) {
    await release();
    throw error;
  } finally { clearTimeout(timeout); }
}

// No model, shell interpolation, clipboard, coordinates or keyboard input.
export async function desktopCard(req, valid) {
  const {child,done} = worker();
  const timer = setTimeout(() => child.kill(), 12000);
  let result, phase = 0;
  try {
    child.stdin.write(JSON.stringify({...req,navigate:false}) + '\n');
    for await (const line of createInterface({ input: child.stdout })) {
      if (req.action === 'probe' && keyPattern.test(line) && !result) result = line;
      else if (req.action !== 'probe' && phase < 2 && line === ['ready','prepared'][phase] && valid()) {
        child.stdin.write(['prepare\n','commit\n'][phase++]);
      } else if (line === 'submitted' && phase === 2) { result = line; phase++; }
      else throw Error('Stale card');
    }
    if (!await done || !result) throw Error('No verified card');
    return result;
  } finally { clearTimeout(timer); child.kill(); }
}

export class MobileReview {
  constructor({id, read, notify, ui = desktopCard, now = Date.now}) {
    Object.assign(this, {id, read, notify, ui, now});
  }

  clear() {
    clearTimeout(this.expiry);
    const c = this.card;
    this.card = null;
    if (c?.lease) this.restoring = c.lease.release();
    return this.restoring;
  }

  update(step) {
    this.step = step;
    if (this.card && !this.busy && this.card.step !== step) void this.clear();
  }

  close() {
    this.closed = true;
    if (!this.busy) return this.clear();
  }

  valid(c) {
    if (!c || c !== this.card || this.closed || (c.lease && !c.lease.alive()) ||
        this.now() < c.start || this.now() >= c.start + ttl) return false;
    try {
      const live = this.read();
      return live && live.step === c.step && live.command === c.command && live.cwd === c.cwd;
    } catch { return false; }
  }

  message(c) {
    return tr('mobileCard', {...c, id:this.id.slice(0,8), seconds:Math.ceil((ttl + c.start - this.now()) / 1000)});
  }

  async poll(step, query = false) {
    if (this.closed || this.busy) return;
    if (this.used === step) return query ? this.lastDecision : undefined;
    if (this.card && !query && this.card.step === step) return;
    if (this.card && this.valid(this.card)) return this.message(this.card);
    if (!query && this.next > this.now() && step === this.last) return;
    this.last = step;
    this.next = this.now() + 3000;
    this.busy = true;
    try {
      if (this.card || this.restoring) await this.clear();
      if (this.closed || (!query && this.warned === step)) return;
      const live = this.read();
      if (!live || live.step !== step) return;
      if (this.issued === step && !query) return;
      const req = {id:this.id, command:live.command, action:'probe'};
      const probe = this.ui === desktopCard ? await openDesktop(req) : await this.ui(req);
      const lease = typeof probe === 'string' ? null : probe;
      const c = this.card = {...live, key:lease ? lease.key : probe, lease, code:nextCode(), mistakes:0, start:this.now()};
      if (!this.valid(c)) { await this.clear(); return; }
      this.expiry = setTimeout(() => { if (this.card === c && !this.busy) void this.clear(); }, ttl);
      this.expiry.unref();
      this.issued = step;
      const msg = this.message(c);
      if (!query) await this.notify(msg);
      return msg;
    } catch {
      this.next = this.now() + 15000;
      if (!this.closed && !query && this.warned !== step) {
        this.warned = step;
        await this.notify(tr('mobileManual'));
      }
      return tr('mobileManual');
    } finally {
      this.busy = false;
      if (this.closed || (this.card && this.now() >= this.card.start + ttl)) await this.clear();
    }
  }

  async decide(code, action, reason) {
    const c = this.card;
    if (this.busy || !c || !/^\d{4}$/.test(code) || !this.valid(c) ||
        !(action === 'allow' && reason === '' || action === 'deny' && /^[^\p{C}\p{Zl}\p{Zp}]{1,200}$/u.test(reason) && reason.trim()))
      return tr('mobileInvalid');
    if (c.code !== code) {
      if (++c.mistakes < 3) return tr('mobileWrong', { left:3 - c.mistakes });
      await this.clear();
      return tr('mobileExpired');
    }
    this.used = c.step; // consume before awaiting the worker, even on uncertain submission
    this.busy = true;
    try {
      const result = await this.ui({id:this.id, key:c.key, command:c.command, action, reason}, () => this.valid(c));
      this.lastDecision = tr(result === 'submitted' ? (action === 'allow' ? 'mobileAllowed' : 'mobileDenied') : 'mobileUnknown');
    } catch { this.lastDecision = tr('mobileUnknown'); }
    finally { await this.clear(); this.busy = false; }
    return this.lastDecision;
  }
}

