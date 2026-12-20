// Antigravity App only. The CLI and the branch handoff never enter this path.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID, createHmac, createHash, timingSafeEqual } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { DATA_DIR } from './config.js';
import { isPrivatePeer } from './adapters/common.js';
import { desktopWorkspace } from './harnesses/agy.js';
import { MobileReview, waiting } from './agy-card.js';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const fail = message => { throw new Error(message); };
const normalize = s => s.replace(/\r\n/g, '\n');
const sameDir = (a, b) => typeof a === 'string' && typeof b === 'string' &&
  path.isAbsolute(a) && path.isAbsolute(b) && path.relative(a, b) === '';

export function allowedDesktop(cfg, peerId, item) {
  const opt = cfg?.desktopRelay;
  return cfg?.enabled === true && cfg.includeDesktop !== false && opt?.enabled === true &&
    isPrivatePeer(peerId) && item?.harness === 'agy' && item.source === 'desktop' && item.desktopIndexed !== false &&
    typeof item.id === 'string' && uuid.test(item.id) && Array.isArray(opt.grants) &&
    opt.grants.some(g => g?.peer === peerId && g.sessionId === item.id && sameDir(g.workspace, item.cwd));
}

// A list can be cached for 30 seconds. Check the live App index again before switching.
export async function verifyDesktopBinding(cfg, peerId, item) {
  return allowedDesktop(cfg, peerId, item) &&
    sameDir(await desktopWorkspace(cfg, item.id), item.cwd) &&
    allowedDesktop(cfg, peerId, item);
}

export function checkText(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 12000 ||
      /\0|^--|<\/?USER_REQUEST>/i.test(text)) fail('桌面原会话只接受普通文本，最多 12000 字符。');
}

// Pin the previous final row. Never read a different session or return a historical tail.
function readRange(file, start, length) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(length);
    if (fs.readSync(fd, buf, 0, length, start) !== length) fail('桌面记录正在变化。');
    return buf;
  } finally { fs.closeSync(fd); }
}

function plainReply(row) {
  return row.type === 'PLANNER_RESPONSE' && row.source === 'MODEL' && row.status === 'DONE' &&
    typeof row.content === 'string' && row.content.trim() && !row.tool_call &&
    (row.tool_calls == null || (Array.isArray(row.tool_calls) && !row.tool_calls.length));
}

function transcriptPath(cfg, id) {
  if (!uuid.test(id)) fail('桌面会话 ID 无效。');
  const root = cfg.desktopBrainDir || path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
  return path.join(root, id, '.system_generated', 'logs', 'transcript.jsonl');
}

export function snapshot(cfg, id) {
  const file = transcriptPath(cfg, id);
  const { size, ino, birthtimeMs } = fs.statSync(file);
  const bytes = Math.min(size, 256 * 1024);
  const data = readRange(file, size - bytes, bytes);
  if (data.at(-1) !== 10) fail('桌面记录尚未写完。');
  const start = data.lastIndexOf(10, bytes - 2) + 1;
  if (!start && size > bytes) fail('桌面末条记录过大，无法确认状态。');
  const anchor = data.subarray(start);
  const row = JSON.parse(anchor.toString('utf8'));
  if (!plainReply(row) || !Number.isSafeInteger(row.step_index)) fail('桌面上轮未确认结束，请先检查工具、审批或正在生成的回复。');
  // A progress message can look like a finished answer while a tool is still running.
  const active = new Set();
  const tail = data.toString('utf8').trimEnd().split('\n');
  if (size > bytes) tail.shift();
  for (const line of tail) {
    if (!line.includes('RUNNING') && !line.includes('SYSTEM_MESSAGE')) continue;
    const entry = JSON.parse(line);
    const task = startedTask(entry, id);
    if (task) active.add(task);
    const event = systemEvent(entry);
    if (event?.finished) active.delete(event.finished);
    if (event?.restart) active.clear();
  }
  if (active.size) fail('上轮后台工具尚未结束。');
  return { file, size, ino, birthtimeMs, anchor, step: row.step_index };
}

// Read only the pinned transcript. Never forward tool arguments, tool output or reasoning.
const digest = s => createHash('sha256').update(s).digest('hex');
const paths = id => {
  const root = path.join(DATA_DIR, 'desktop-pending');
  return { root, lock: path.join(root, id + '.json'), history: path.join(root, id + '.receipts') };
};
const owner = (peerId, item) => digest(JSON.stringify([peerId, item.id, path.resolve(item.cwd)]));
const approval = new Set(['AWAITING_APPROVAL', 'PENDING_APPROVAL', 'WAITING_FOR_APPROVAL', 'AWAITING_USER_APPROVAL']);
const running = new Set(['PENDING', 'RUNNING', 'IN_PROGRESS', 'STREAMING', 'GENERATING']);

function readRows(base) {
  const { file, size, anchor } = base;
  const st = fs.statSync(file);
  const n = st.size - size;
  if (st.ino !== base.ino || st.birthtimeMs !== base.birthtimeMs || n < 0 || n > 2 * 1024 * 1024)
    fail('桌面记录被替换、截断或超出读取上限。');
  const buf = readRange(file, size - anchor.length, n + anchor.length);
  if (!buf.subarray(0, anchor.length).equals(anchor)) fail('桌面历史发生变化。');
  if (!n || buf.at(-1) !== 10) return [];
  const rows = buf.subarray(anchor.length).toString('utf8').trimEnd().split('\n').map(s => JSON.parse(s));
  if (rows.some((r, i) => r?.step_index !== base.step + i + 1)) fail('桌面记录序号不连续。');
  return rows;
}

// The App may leave GENERIC at RUNNING forever and append a separate task notice.
// Match only the native envelope and the exact session/step. Never forward its payload.
function systemEvent(row) {
  if (row.source !== 'SYSTEM' || row.type !== 'SYSTEM_MESSAGE' || row.status !== 'DONE') return null;
  const text = normalize(String(row.content || '')).trimEnd();
  const match = text.match(/(?:^|\n)<SYSTEM_MESSAGE>\n\[Message\] timestamp=\S+ sender=(\S+) priority=(MESSAGE_PRIORITY_\w+) content=([\s\S]+)\n<\/SYSTEM_MESSAGE>$/);
  if (!match) return null;
  const [, sender, priority, body] = match;
  if (sender === 'system' && priority === 'MESSAGE_PRIORITY_LOW' &&
      body === '[Notice] All your subagents and background tasks have been stopped due to server restart. If you want a subagent to continue working, it needs to be revived by sending it a new message. If resuming work, please check on status and restart as needed.')
    return { restart: true };
  if (priority === 'MESSAGE_PRIORITY_HIGH' && body.startsWith('Task id "' + sender + '" finished with result:\n'))
    return { finished: sender };
  return null;
}

function startedTask(row, id) {
  if (row.source !== 'MODEL' || row.type !== 'GENERIC' || row.status !== 'RUNNING') return null;
  const key = id + '/task-' + row.step_index;
  return normalize(String(row.content || '')).split('\n', 2)[1] ===
    'Tool is running as a background task with task id: ' + key ? key : null;
}

// A native refusal ends the tool, not the turn. Only consume the exact App
// envelope for one adjacent command. Never relay the error or alternative.
function commandDenied(previous, row) {
  if (row.type !== 'GENERIC' || row.status !== 'ERROR' || typeof row.error !== 'string' ||
      row.tool_call || row.tool_calls?.length || previous?.type !== 'PLANNER_RESPONSE' ||
      previous.status !== 'DONE' || previous.tool_calls?.length !== 1) return false;
  const call = previous.tool_calls[0];
  if (call.name !== 'run_command' || typeof call.args?.CommandLine !== 'string') return false;
  // App stores CommandLine as a JSON string inside the arguments object.
  let command;
  try { command = JSON.parse(call.args.CommandLine); }
  catch { return false; }
  if (typeof command !== 'string' || !command.trim()) return false;
  // A hook denial omits the command. Require the same native error in the
  // result envelope as well as the adjacent single run_command above.
  const hook = 'tool call denied by pre-tool hook: ';
  if (row.error.startsWith(hook)) {
    return row.error.slice(hook.length).trim().length > 0 && typeof row.content === 'string' &&
      normalize(row.content).trimEnd().endsWith('\nEncountered error in step execution: ' + normalize(row.error).trimEnd());
  }
  const prefix = 'permission check failed for command "' + command + '": user denied permission to run command:\n' +
    command + '\nThe following instruction was provided by the user as an alternative: ';
  return row.error.startsWith(prefix) && row.error.slice(prefix.length).trim().length > 0;
}

function inspectTurn(base, textHash) {
  const [first, ...rest] = readRows(base);
  if (!first) return { empty: true, stage: '等待桌面写入' };
  const content = normalize(String(first.content || '')).split('\n<ADDITIONAL_METADATA>')[0];
  if (first.type !== 'USER_INPUT' || first.source !== 'USER_EXPLICIT' || first.status !== 'DONE' ||
      digest(content) !== textHash) fail('本轮首条记录与手机原话不符。');
  let pending = 0, final = null;
  const session = path.basename(path.resolve(base.file, '../../..'));
  const background = new Set();
  for (const [i, row] of rest.entries()) {
    const event = systemEvent(row);
    if (i === 0 && event?.restart) continue;
    if (event?.finished && background.delete(event.finished)) continue;
    const task = startedTask(row, session);
    if (task && pending > 0) {
      pending--;
      background.add(task);
      continue;
    }
    if (row.source !== 'MODEL' || !['PLANNER_RESPONSE', 'GENERIC'].includes(row.type))
      fail('检测到其他输入或未知事件，无法判定回复归属。');
    if (final) fail('本轮出现多个模型回复或额外事件。');
    if (pending === 1 && commandDenied(rest[i - 1], row)) {
      pending--;
      continue;
    }
    if (row.status !== 'DONE') {
      if (i !== rest.length - 1) fail('未完成的步骤后出现其他事件。');
      if (approval.has(row.status)) return { stage: '等待桌面审批', approval: true };
      if (!running.has(row.status)) fail('桌面任务中止或状态无法识别。');
      return { stage: pending || row.tool_calls?.length ? '等待工具结果' : '模型处理中' };
    }
    if (row.type === 'GENERIC') {
      if (!pending || row.tool_calls?.length || row.tool_call) fail('无法匹配桌面工具结果。');
      pending--;
    } else if (pending) {
      fail('工具调用与结果数量不符。');
    } else if (row.tool_calls?.length) {
      if (!Array.isArray(row.tool_calls) || row.tool_calls.some(c => typeof c?.name !== 'string' || !c.name))
        fail('无法识别桌面工具调用。');
      pending = row.tool_calls.length;
    } else if (plainReply(row)) {
      if (!background.size) final = row;
    } else fail('无法识别桌面回复。');
  }
  if (background.size) return { stage: '等待后台工具完成' };
  if (final) return { stage: '核对最终答复', reply: final.content, step: final.step_index };
  const last = rest.at(-1);
  const call = pending === 1 && last?.type === 'PLANNER_RESPONSE' && last.tool_calls?.length === 1 &&
    last.tool_calls[0].name === 'run_command' ? last.tool_calls[0] : null;
  return { stage: pending ? '等待工具结果' : '模型处理中',
    review: call ? { step:last.step_index + 1, user:first.step_index, args:call.args } : null };
}

const questionHash = text => digest('<USER_REQUEST>\n' + normalize(text) + '\n</USER_REQUEST>');
export function readTurn(base, text) {
  return inspectTurn(base, questionHash(text)).reply ?? null;
}

function receipts(history) {
  if (!fs.existsSync(history)) return [];
  try {
    const list = JSON.parse(fs.readFileSync(history, 'utf8'));
    if (Array.isArray(list) && list.every(x => /^[a-f0-9]{64}$/.test(x))) return list;
  } catch { /* Report the same error for malformed or unreadable receipts. */ }
  fail('无法核对历史回执，未发送。');
}

function markDelivered(history, key) {
  const tmp = history + '.' + randomUUID();
  const data = JSON.stringify([...receipts(history).slice(-255), key]);
  try {
    fs.writeFileSync(tmp, data, { flag: 'wx', mode: 0o600, flush: true });
    fs.renameSync(tmp, history);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

// Create this marker before handing out a job. A restart may read the result but never resubmit.
function reserve(job) {
  const { base, task, key } = job;
  const marker = {
    v: 1, requestId: task.requestId, since: Date.now(), key,
    owner: owner(task.peerId, task.item), textHash: questionHash(task.text),
    size: base.size, ino: base.ino, birthtimeMs: base.birthtimeMs, step: base.step,
    length: base.anchor.length, anchorHash: digest(base.anchor),
  };
  fs.writeFileSync(paths(task.item.id).lock, JSON.stringify(marker), { flag: 'wx', mode: 0o600, flush: true });
}

function restore(cfg, item, peerId) {
  const { lock } = paths(item.id);
  const m = JSON.parse(fs.readFileSync(lock, 'utf8'));
  if (m?.v !== 1 || m.owner !== owner(peerId, item) || !uuid.test(m.requestId) ||
      !/^[a-f0-9]{64}$/.test(m.key) || !/^[a-f0-9]{64}$/.test(m.textHash) ||
      !Number.isSafeInteger(m.step) || !Number.isSafeInteger(m.size) || !Number.isSafeInteger(m.length) ||
      m.length < 1 || m.length > 256 * 1024 || m.size < m.length) fail('待核对记录不属于当前授权或格式不符。');
  const file = transcriptPath(cfg, item.id);
  const anchor = readRange(file, m.size - m.length, m.length);
  if (digest(anchor) !== m.anchorHash) fail('原会话基线已变化。');
  return { ...m, file, anchor };
}

function checkedTurn(base, hash) {
  try { return inspectTurn(base, hash); }
  catch (e) { fail(e instanceof SyntaxError || e.code ? '桌面记录暂不可读。' : e.message); }
}

// Each authenticated poll is single-use. The Sidecar never sends the control token
// to a port that could have been taken over while Relay was offline.
export function sign(token, value) {
  return createHmac('sha256', token).update('yuan/agy/v1\n' + value).digest('hex');
}
export function verified(token, value, mac) {
  return typeof mac === 'string' && /^[a-f0-9]{64}$/.test(mac) &&
    timingSafeEqual(Buffer.from(sign(token, value)), Buffer.from(mac));
}

export class DesktopBridge {
  jobs = new Map();
  seen = new Map();

  async review(peerId, item, decision) {
    const jobs = [...this.jobs.values()].filter(j => j.task.peerId === peerId &&
      j.task.item.id === item?.id && j.sent && j.active() && !j.error && j.review);
    if (jobs.length !== 1) return;
    const review = jobs[0].review;
    if (decision) return review.decide(decision.code, decision.action, decision.reason);
    if (review.step != null) return review.poll(review.step, true);
  }

  get connected() {
    return Date.now() - (this.lastPoll || 0) < 10000;
  }

  // readOnly still protects the CLI and transfers. A grant only enables the App route.
  access(cfg, peerId, item) {
    if (item?.harness !== 'agy' || item.source !== 'desktop') return undefined;
    if (!allowedDesktop(cfg, peerId, item)) return { authorized: false };
    return { authorized: true, connected: this.connected, pending: this.pending(cfg, peerId, item) };
  }

  // Synchronous claim before returning any text. No retries, even if the HTTP reply is lost.
  poll(token, headers) {
    const nonce = headers['x-yuan-nonce'];
    const action = headers['x-yuan-action'];
    const now = Date.now();
    const input = nonce + '/' + action;
    if (!/^\d{13}-[0-9a-f-]{36}$/.test(nonce) || Math.abs(now - Number(nonce.slice(0, 13))) > 15000 ||
        !verified(token, input, headers['x-yuan-proof'])) return null;
    for (const [k, until] of this.seen) if (until < now) this.seen.delete(k);
    if (this.seen.has(nonce)) return null;
    this.seen.set(nonce, now + 31000);
    let task = null;
    if (action === 'claim') {
      for (const job of this.jobs.values()) {
        if (job.claimed || job.error || job.deadline <= now || !job.active()) continue;
        try {
          const base = snapshot(job.cfg, job.task.item.id);
          if (base.size !== job.base.size || base.ino !== job.base.ino || !base.anchor.equals(job.base.anchor))
            fail('桌面会话已更新，请核对后再发。');
          reserve(job);
          job.claimed = true;
          task = { ...job.task, expires: now + 5000, size: base.size, step: base.step };
          break;
        } catch { job.error = '领取前桌面状态已变化或无法加锁，未发送。'; }
      }
    } else {
      const [state, requestId] = String(action).split('/');
      const job = this.jobs.get(requestId);
      if (job?.claimed && !job.sent && !job.error) {
        if (state === 'sent') job.sent = true;
        else if (state === 'rejected') {
          job.error = 'Sidecar 拒绝投递，请核对授权、桌面状态和程序路径。';
          job.rejected = true;
        } else job.error = 'Sidecar 未确认投递。';
      }
    }
    const payload = JSON.stringify(task);
    return { payload, proof: sign(token, input + '\n' + payload) };
  }

  pending(cfg, peerId, item) {
    return allowedDesktop(cfg, peerId, item) && fs.existsSync(paths(item.id).lock);
  }

  // Recheck on the next interaction after a restart. No command execution or implicit resend.
  async recover(cfg, peerId, item, active, deliver, stableMs = 2500) {
    if (!active() || !this.pending(cfg, peerId, item)) return false;
    const { lock, history } = paths(item.id);
    const valid = async () => sameDir(await desktopWorkspace(cfg, item.id), item.cwd) &&
      active() && allowedDesktop(cfg, peerId, item);
    if (!await valid()) fail('无法确认原工作区，请在桌面核对。');
    let b;
    try { b = restore(cfg, item, peerId); }
    catch { fail('上轮待核对记录无法匹配，请在桌面检查，未重新投递。'); }
    if (this.jobs.has(b.requestId)) fail('原任务正在运行。');
    if (receipts(history).includes(b.key)) {
      fs.unlinkSync(lock);
      return false;
    }
    const prev = checkedTurn(b, b.textHash);
    if (!prev.reply) fail('上轮仍待核对，' + prev.stage + '。可用 /s 再查，未重发。');
    await sleep(stableMs);
    if (!await valid()) fail('授权或绑定已变化。');
    const again = checkedTurn(b, b.textHash);
    let current;
    try { current = restore(cfg, item, peerId); } catch { fail('上轮待核对记录已改变。'); }
    if (again.step !== prev.step || again.reply !== prev.reply || current.requestId !== b.requestId)
      fail('上轮答复尚未稳定，请稍后用 /s 核对。');
    try { await deliver(prev.reply); }
    catch { fail('渠道未确认收件，已保留上轮结果，可用 /s 再查。'); }
    markDelivered(history, b.key);
    fs.unlinkSync(lock);
    return true;
  }

  async run(cfg, peerId, item, text, active, options = {}) {
    const { messageId, claimMs = 8000, tick = 400, stableMs = 2500, activity, deliver } = options;
    checkText(text);
    if (!['number', 'string'].includes(typeof messageId) || !String(messageId).trim())
      fail('缺少渠道消息编号，无法防止重复投递，未发送。');
    const key = digest(JSON.stringify([peerId, String(messageId)]));
    const valid = () => active() && allowedDesktop(cfg, peerId, item);
    if (!valid()) fail('桌面接续未启用、已取消或未授权。');
    if (!sameDir(await desktopWorkspace(cfg, item.id), item.cwd)) fail('无法从桌面索引确认授权工作区，未发送。');
    if (!valid()) fail('绑定已更改，未发送。');
    const { root, lock, history } = paths(item.id);
    fs.mkdirSync(root, { recursive: true });
    if (fs.existsSync(lock)) fail('会话有待核对的投递，未发送。请用 /s 核对。');
    if (receipts(history).includes(key)) fail('已处理这条渠道消息，未重复投递。');
    const requestId = randomUUID();
    const task = { peerId, item: { harness: 'agy', source: 'desktop', id: item.id, cwd: item.cwd }, text, requestId };
    const job = { task, key, active: valid, cfg, deadline: Date.now() + claimMs };
    const hash = questionHash(text);
    let stage, since, candidate, warned = false;
    const report = info => {
      if (stage !== info.stage) {
        stage = info.stage;
        activity?.(stage, Boolean(info.approval && !warned));
        if (info.approval) warned = true;
      }
    };
    try {
      try { job.base = snapshot(cfg, item.id); }
      catch { fail('桌面上轮未结束或记录不可读，请先在桌面核对。'); }
      this.jobs.set(requestId, job);
      if (options.notify) job.review = new MobileReview({
        id:item.id, notify:options.notify,
        read:() => {
          if (!job.sent || !valid() || job.error || this.jobs.get(requestId) !== job) return;
          const call = checkedTurn(job.base, hash).review;
          if (!call) return;
          const command = JSON.parse(call.args.CommandLine);
          const cwd = call.args.Cwd == null ? item.cwd : JSON.parse(call.args.Cwd);
          // Never abbreviate, hide extra lines or approve a different working directory.
          if (typeof command !== 'string' || !command.trim() || command !== command.trim() ||
              command.length > 600 || /[\p{C}\p{Zl}\p{Zp}`]|\[CQ:/u.test(command) ||
              !sameDir(cwd,item.cwd) || cwd.length > 260 || /[\p{C}`]/u.test(cwd)) fail('unsupported card');
          const db = cfg.desktopSummaryDb ?? path.resolve(job.base.file, '../../../../..', 'conversation_summaries.db');
          if (waiting(db,item,{...call,command})) return {step:call.step, command, cwd};
        }
      });
      report({ stage: '等待桌面领取' });
      while (valid()) {
        if (job.error) fail(job.error);
        if (!job.claimed && Date.now() >= job.deadline) fail('桌面 Sidecar 未连接，未发送。可稍后再试或手动接力。');
        if (job.claimed && !job.sent) report({ stage: '等待投递回执' });
        if (job.claimed && (job.sent || Date.now() > job.deadline + 18000)) {
          const info = checkedTurn(job.base, hash);
          if (job.review && job.sent) {
            job.review.update(info.review?.step);
            if (info.review) void job.review.poll(info.review.step);
          }
          if (!job.sent && info.empty && Date.now() > job.deadline + 25000)
            fail('未收到投递回执。');
          report(info);
          if (info.reply !== candidate?.reply || info.step !== candidate?.step) {
            candidate = info;
            since = Date.now();
          }
          if (info.reply && Date.now() - since >= stableMs) {
            if (!sameDir(await desktopWorkspace(cfg, item.id), item.cwd) || !valid())
              fail('工作区或绑定发生变化。');
            if (job.error) fail(job.error);
            const final = checkedTurn(job.base, hash);
            if (final.step !== info.step || final.reply !== info.reply) fail('答复在回传前发生变化。');
            try { if (deliver) await deliver(final.reply); }
            catch { fail('渠道未确认收件，请用 /s 核对。'); }
            markDelivered(history, key);
            fs.unlinkSync(lock);
            return final.reply;
          }
        }
        await sleep(tick);
      }
      fail('已停止等待或绑定已更改。');
    } catch (e) {
      if (job.claimed && !job.rejected) {
        const reason = e.code || e instanceof SyntaxError ? '无法核对桌面记录。' : e.message;
        fail(reason + ' 可能已送达，已暂停此会话，可用 /s 核对，勿重复发送。');
      }
      throw e;
    } finally {
      if (job.review) await job.review.close();
      this.jobs.delete(requestId);
      if (job.rejected) fs.unlinkSync(lock);
    }
  }
}
