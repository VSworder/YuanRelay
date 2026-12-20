// 接线员核心：指令解析、会话枚举、绑定、加锁执行。
// 这一层不调任何模型——只做路由。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { OUT_DIR, patchDispatchConfig } from './config.js';
import { peer, saveState } from './state.js';
import { enqueue } from './queue.js';
import { allowedDesktop, verifyDesktopBinding, DesktopBridge } from './agy-desktop.js';
import { truncate, fmtTime, shortPath, shortId, oneLine, stripAnsi } from './util.js';
import { harnesses, harnessIds, aliases, harnessCapabilities } from './harnesses/index.js';
import { discoverCcModels } from './harnesses/cc.js';
import { isGroupPeer, describeChannel } from './adapters/common.js';
import { collect } from './harnesses/spawn-util.js';
import { systemHealth } from './sysinfo.js';
import { resolveWorkspace } from './workspaces.js';
import { registerSession } from './dsh-workspace.js';
import {
  loadDispatch,
  saveDispatch,
  getDispatchSessionId,
  saveDispatchSession,
  isDispatchSessionId,
  writeDispatchPeer,
  ensureAgyDispatchWorkspace,
  dispatcherCfg,
  takeTransferNote,
  buildSelfMeta,
} from './dispatch.js';
import { tr, isEnglish } from './i18n.js';
import { say, fmtDur } from './voice.js';
import { readAllBalances, formatBalanceReport } from './balance.js';
import { loadProfile, loadMemory } from './memory.js';
import { readFullTranscript } from './session-read.js';
import {
  writeReturnHandoff,
  clearWorkspaceHandoff,
  listHandoffs,
  getPairByBranch,
  removePair,
  sliceDeltaTurns,
  buildDeltaSyncPrompt,
  computeWatermark,
  updatePairWatermark,
  sweepConsumedWorkspaceRules,
  normPath,
} from './handoff.js';

const KNOWN_COMMANDS = new Set([
  'help', '?', 'h', 'ls', 'list', 'u', 'use', 'new', 'fork', 'stopbg', 'home', 'yxj', 'engine', 'handoff',
  'model', 'effort',
  's', 'status', 'stop', 'last', 'clean', 'id', 'balance', 'reset', 'notebook',
  ...Object.keys(aliases),
]);
const ALL_CAP = 30;
const PAGE = 10;

function buildHelp(dispatchEnabled) {
  const lines = [
    dispatchEnabled ? tr('helpTitle') : tr('helpCommands'),
    tr('helpSessions'),
    tr('helpCounts'),
    tr('helpList', { engines: harnessIds.join('|') }),
    tr('helpBind'),
    tr('helpNew'),
    tr('helpDirect'),
    tr('helpChat'),
    '',
    tr('helpEngines'),
    tr('helpEngine'),
    tr('helpModel'),
    tr('helpEffort'),
    tr('helpHandoff'),
    tr('helpBackground'),
  ];
  if (dispatchEnabled) {
    lines.push(tr('helpHome'));
  }
  lines.push(
    '',
    tr('helpTools'),
    tr('helpStatus'),
    tr('helpApproval'),
    tr('helpStop'),
    tr('helpLast'),
    tr('helpClean'),
    tr('helpBalance'),
  );
  if (dispatchEnabled) {
    lines.push(tr('helpNotebook'));
  }
  return lines.join('\n');
}

function fmtSize(n) {
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

export class Router {
  desktop = new DesktopBridge();

  constructor({ cfg, log }) {
    this.cfg = cfg;
    this.log = log;
    this.cache = new Map();
    // 每次运行一个记录：runId -> rec；current 指向该 peer 最近一次运行
    this.running = new Map();
    this.current = new Map();
    this.runSeq = 0;
    this.pendingClaims = new Set();
    this.senders = new Map();
    this.imageSenders = new Map(); // peerId -> async (absPath) => void，由 OneBot 适配器登记
    this.fileSenders = new Map(); // peerId -> async (absPath, displayName) => void，由 OneBot 适配器登记
    this.unbindTimers = new Map();
    this.transfers = new Map(); // peerId -> { card, execute, send, timer }，跨会话转述待确认
    this.pendingSends = new Map(); // peerId -> { card, execute, send, meta, timer }，工作区文件发送待确认
  }

  // ---------- 运行登记 ----------
  startRun(peerId, { key, label, ac }) {
    const id = ++this.runSeq;
    const rec = {
      id,
      peerId,
      key,
      label,
      ac,
      since: Date.now(),
      stopped: false,
      first: null,
      interval: null,
      activities: [],
    };
    this.running.set(id, rec);
    this.current.set(peerId, id);
    return rec;
  }

  recordActivity(rec, label) {
    if (!rec || !label) return;
    const s = String(label).replace(/\s+/g, ' ').trim().slice(0, 48);
    if (!s) return;
    if (rec.activities[rec.activities.length - 1] === s) return;
    rec.activities.push(s);
    if (rec.activities.length > 3) rec.activities = rec.activities.slice(-3);
  }

  runsFor(peerId) {
    return [...this.running.values()].filter((r) => r.peerId === peerId).sort((a, b) => a.id - b.id);
  }

  currentRun(peerId) {
    const id = this.current.get(peerId);
    return id ? this.running.get(id) : undefined;
  }

  finish(rec) {
    if (!rec) return;
    clearTimeout(rec.first);
    if (rec.interval) clearInterval(rec.interval);
    this.running.delete(rec.id);
    if (this.current.get(rec.peerId) === rec.id) {
      const rest = this.runsFor(rec.peerId);
      if (rest.length) this.current.set(rec.peerId, rest[rest.length - 1].id);
      else this.current.delete(rec.peerId);
    }
    this.touch(rec.peerId); // 一轮结束也算互动
  }

  /** 绑定状态代次：用户显式改绑定/解绑时 +1，慢轮次结束时不覆盖新选择 */
  bumpEpoch(p) {
    p.epoch = (p.epoch || 0) + 1;
    return p.epoch;
  }

  /** 关机：中止所有在跑的子进程，清掉定时器（index.js 在 SIGINT/SIGTERM 调用） */
  shutdown() {
    for (const rec of [...this.running.values()]) {
      rec.stopped = true;
      try {
        rec.ac.abort();
      } catch {}
    }
    for (const t of this.unbindTimers.values()) clearTimeout(t);
    this.unbindTimers.clear();
    for (const cur of this.transfers.values()) clearTimeout(cur.timer);
    this.transfers.clear();
    for (const cur of this.pendingSends.values()) clearTimeout(cur.timer);
    this.pendingSends.clear();
  }

  /** 每次互动重置自动解绑计时 */
  touch(peerId) {
    const ms = this.cfg.autoUnbindMs ?? 180000;
    if (!ms) return;
    const t = this.unbindTimers.get(peerId);
    if (t) clearTimeout(t);
    this.unbindTimers.set(
      peerId,
      setTimeout(() => this.autoUnbind(peerId), ms),
    );
  }

  async autoUnbind(peerId) {
    const ms = this.cfg.autoUnbindMs ?? 180000;
    if (this.runsFor(peerId).length) return this.touch(peerId); // 还有运行没结束，先别解
    const p = peer(peerId);
    if (!p.binding && !p.pending) return;
    const was = p.binding
      ? `${p.binding.harness} · ${shortPath(p.binding.cwd) || '?'} · ${shortId(p.binding.id)}`
      : tr('pendingSession', { engine: p.pending?.harness });
    this.bumpEpoch(p);
    p.binding = null;
    p.pending = null;
    p.forkNext = false;
    saveState();
    const send = this.senders.get(peerId);
    if (send) {
      const span = ms >= 60000 ? tr('minutes', { count: Math.round(ms / 60000) }) : tr('seconds', { count: Math.round(ms / 1000) });
      try {
        await send(say('autoUnbind', { span, was }));
      } catch {}
    }
  }

  // ---------- 跨会话转述：先发确认卡片，用户确认后才执行 ----------
  requestTransfer(peerId, { card, execute, send, meta = {} }) {
    if (this.transfers.has(peerId)) {
      return { ok: false, error: tr('transferWaiting') };
    }
    const now = Date.now();
    const p = peer(peerId);
    p.lastTransfer = {
      id: now,
      status: 'pending',
      at: now,
      from: meta.from || null,
      to: meta.to || null,
      note: meta.note || '',
      notified: false,
    };
    saveState();
    const ms = this.cfg.transferConfirmMs ?? 120000;
    const timer = setTimeout(() => {
      if (!this.transfers.has(peerId)) return;
      this.transfers.delete(peerId);
      this.markTransfer(peerId, { status: 'expired', finishedAt: Date.now() });
      Promise.resolve(send(tr('transferExpired'))).catch(() => {});
    }, ms);
    if (timer.unref) timer.unref();
    this.transfers.set(peerId, { card, execute, send, timer });
    Promise.resolve(send(card)).catch(() => {});
    return { ok: true };
  }

  /** 更新最近一次转述的记录（持久化，供前台下一轮和 relay_transfer_status 使用） */
  markTransfer(peerId, patch) {
    const p = peer(peerId);
    if (!p.lastTransfer) return null;
    Object.assign(p.lastTransfer, patch);
    saveState();
    return p.lastTransfer;
  }

  clearTransfer(peerId) {
    const cur = this.transfers.get(peerId);
    if (!cur) return null;
    clearTimeout(cur.timer);
    this.transfers.delete(peerId);
    return cur;
  }

  // ---------- 工作区文件发送确认：先发确认卡片，用户确认后才上传 ----------
  requestFileSend(peerId, { card, execute, send, meta = {} }) {
    if (this.pendingSends.has(peerId)) {
      return { ok: false, error: tr('sendWaiting') };
    }
    const ms = this.cfg.transferConfirmMs ?? 120000;
    const timer = setTimeout(() => {
      if (!this.pendingSends.has(peerId)) return;
      this.pendingSends.delete(peerId);
      Promise.resolve(send(tr('sendExpired'))).catch(() => {});
    }, ms);
    if (timer.unref) timer.unref();
    this.pendingSends.set(peerId, { card, execute, send, meta, timer });
    Promise.resolve(send(card)).catch(() => {});
    return { ok: true };
  }

  clearFileSend(peerId) {
    const cur = this.pendingSends.get(peerId);
    if (!cur) return null;
    clearTimeout(cur.timer);
    this.pendingSends.delete(peerId);
    return cur;
  }

  async listAll(hid, force = false) {
    const c = this.cache.get(hid);
    const disp = loadDispatch();
    const dispCwd = this.cfg.dispatch?.cwd
      ? path.resolve(String(this.cfg.dispatch.cwd)).toLowerCase().replace(/[\\/]+$/, '')
      : '';
    const isDispatchResidue = (x) => {
      if (isDispatchSessionId(disp, x.id)) return true;
      if (dispCwd && x.cwd) {
        const norm = path.resolve(String(x.cwd)).toLowerCase().replace(/[\\/]+$/, '');
        if (norm === dispCwd) return true;
      }
      return false;
    };
    const filterSelf = (arr) => arr.filter((x) => !isDispatchResidue(x));
    if (!force && c && Date.now() - c.at < 30000) return filterSelf(c.items);
    let items = [];
    try {
      items = await harnesses[hid].list(this.cfg[hid]);
    } catch (e) {
      this.log(`[list] ${hid} 失败：${e.message}`);
      items = [];
    }
    this.cache.set(hid, { at: Date.now(), items });
    return filterSelf(items);
  }

  isDesktopBound(peerId) {
    return peer(peerId).binding?.source === 'desktop';
  }

  async handle(peerId, raw, send, attachments = [], messageId) {
    this.senders.set(peerId, send);
    this.touch(peerId);
    const p0 = peer(peerId);
    p0.lastGapMs = p0.lastActive ? Date.now() - p0.lastActive : null;
    p0.lastActive = Date.now();
    const text = String(raw ?? '').trim();
    const boundText = p0.binding?.source === 'desktop' ? String(raw ?? '') : text;
    // 节奏信号：最近一分钟来了几条、多长；只给事实，不下"他在忙"的判断
    const nowMs = Date.now();
    p0.recent = (p0.recent || []).filter((x) => nowMs - x.t < 120000);
    p0.recent.push({ t: nowMs, len: text.length });
    if (p0.recent.length > 12) p0.recent = p0.recent.slice(-12);
    if (!text && !attachments.length) return send(tr('emptyMessage'));

    // Keep approval queries out of the model, the desktop and unrelated confirmation queues.
    if (/^\/(?:审批|批准|拒绝|approval|approve|deny|reject|y|n)(?:\s|$)/i.test(text)) {
      if (attachments.length) return send(tr('commandAttachment'));
      if (!/^\/(?:审批|approval)$/i.test(text)) {
        const allow = /^\/(?:批准|approve|y) +(\d{4})$/i.exec(text);
        const deny = /^\/(?:拒绝|deny|reject|n) +(\d{4})(?: +(.{1,200}))?$/iu.exec(text);
        const b = p0.binding;
        if ((!allow && !deny) || !allowedDesktop(this.cfg.agy, peerId, b)) return send(tr('mobileInvalid'));
        const decision = { code:(allow || deny)[1], action:allow ? 'allow' : 'deny',
          reason:allow ? '' : (deny[2]?.trim() || '取消') };
        return send(await this.desktop.review(peerId, b, decision) || tr('mobileInvalid'));
      }
      return this.cmdDesktopReview(peerId, send);
    }
    if (p0.binding?.source === 'desktop' && !attachments.length &&
        /^(?:(?:批准|同意|拒绝|允许)(?:本次|一次)?|(?:本次|仅本次)(?:允许|批准)|确认|approve|reject|deny|confirm|yes|no)(?:\s+\S+)?[。.!！]?$/i.test(text) &&
        this.desktop.pending(this.cfg.agy, peerId, p0.binding))
      return this.cmdDesktopReview(peerId, send);

    // 有待确认的跨会话转述：确认/取消由 relay 直接处理，这条消息不进模型。
    // 回其他内容则取消转述，并照常把这条消息往下处理。
    const pendingTransfer = this.transfers.get(peerId);
    if (pendingTransfer) {
      const low = text.toLowerCase();
      if (text === '确认转述' || text === '确认' || low === 'confirm' || low === 'yes') {
        this.clearTransfer(peerId);
        this.markTransfer(peerId, { status: 'running', startedAt: Date.now() });
        await send(tr('confirmed'));
        Promise.resolve()
          .then(() => pendingTransfer.execute())
          .then((res) => {
            const ok = !res || res.ok !== false;
            this.markTransfer(peerId, {
              status: ok ? 'done' : 'failed',
              finishedAt: Date.now(),
              preview: ok ? String((res && res.text) || '').replace(/\s+/g, ' ').slice(0, 400) : '',
              error: ok ? '' : String((res && res.error) || tr('unknownError')).slice(0, 300),
              sessionId: (res && res.sessionId) || null,
              notified: false,
            });
            if (!ok) {
              Promise.resolve(send(tr('transferFailed', { error: (res && res.error) || tr('unknownError') }))).catch(() => {});
            }
          })
          .catch((e) => {
            this.markTransfer(peerId, {
              status: 'failed',
              finishedAt: Date.now(),
              error: String(e.message || e).slice(0, 300),
              notified: false,
            });
            Promise.resolve(send(tr('transferFailed', { error: e.message || e }))).catch(() => {});
          });
        return;
      }
      this.clearTransfer(peerId);
      this.markTransfer(peerId, { status: 'cancelled', finishedAt: Date.now() });
      if (text === '取消' || text === '不转' || low === 'cancel' || low === 'no') return send(tr('canceled'));
      await send(tr('transferSkipped'));
    }

    // 有待确认的工作区文件发送：确认/取消由 relay 直接处理，不进模型。
    const pendingSend = this.pendingSends.get(peerId);
    if (pendingSend) {
      const low = text.toLowerCase();
      if (text === '确认发送' || text === '确认' || low === 'confirm' || low === 'yes') {
        this.clearFileSend(peerId);
        try {
          await pendingSend.execute();
          return send(tr('sent', { name: pendingSend.meta?.name || tr('fileLabel') }));
        } catch (e) {
          return send(tr('sendFailed', { error: e.message || e }));
        }
      }
      this.clearFileSend(peerId);
      if (text === '取消' || text === '不发' || low === 'cancel' || low === 'no') return send(tr('sendCanceled'));
      await send(tr('sendSkipped'));
    }

    // 绑定状态下的逃生词：仅在开启自然语言前台时生效
    if (this.cfg.dispatch?.enabled && text && /^(回前台|回小渊|叫小渊|让小渊来|接小渊)$/.test(text)) {
      if (p0.binding) {
        const was = `${p0.binding.harness} · ${shortPath(p0.binding.cwd) || '?'} · ${shortId(p0.binding.id)}`;
        this.bumpEpoch(p0);
        p0.binding = null;
        p0.pending = null;
        p0.forkNext = false;
        saveState();
        return send(say('backHome', { was }));
      }
      return send(tr('here'));
    }

    // 中文斜杠也认一个
    if (text === '/余额') return this.cmdBalance(send);
    if (text === '/本子') return this.cmdNotebook(send);
    if (text === '/换页') return this.cmdResetDispatch(send);
    if (text === '/引擎' || text.startsWith('/引擎 ')) {
      return this.cmdEngine(peerId, text.slice(3).trim(), send);
    }
    if (text === '/交接' || text.startsWith('/交接 ')) {
      return this.cmdHandoff(peerId, text.slice(3).trim(), send);
    }
    if (text === '/模型' || text.startsWith('/模型 ')) {
      return this.cmdModel(peerId, text.slice(3).trim(), send);
    }
    if (text === '/强度' || text.startsWith('/强度 ')) {
      return this.cmdEffort(peerId, text.slice(3).trim(), send);
    }

    const m = text.match(/^\/([A-Za-z?]+)\s*([\s\S]*)$/);
    if (!m) return this.toBound(peerId, boundText, send, attachments, messageId);

    const name = m[1].toLowerCase();
    // 不认识的斜杠指令：绑定时原样转发给目标会话（/model、/compact 之类归它管）
    if (!KNOWN_COMMANDS.has(name)) {
      if (p0.binding) return this.toBound(peerId, boundText, send, attachments, messageId);
      return send(tr('unknownCommand', { name }));
    }
    if (attachments.length) return send(tr('commandAttachment'));

    const rest = m[2].trim();

    if (name === 'help' || name === '?') return send(buildHelp(Boolean(this.cfg.dispatch?.enabled)));
    if (name === 'h' || name === 'ls' || name === 'list') return this.cmdList(peerId, rest, send);
    if (name === 'u' || name === 'use') return this.cmdUse(peerId, rest, send);
    if (name === 'new') return this.cmdNew(peerId, rest, send);
    if (name === 'fork') return this.cmdFork(peerId, send);
    if (name === 'stopbg') return this.cmdStopBg(peerId, send);
    if (name === 'home' || name === 'yxj') return this.cmdYxj(peerId, send);
    if (name === 'engine') return this.cmdEngine(peerId, rest, send);
    if (name === 'model') return this.cmdModel(peerId, rest, send);
    if (name === 'effort') return this.cmdEffort(peerId, rest, send);
    if (name === 'handoff') return this.cmdHandoff(peerId, rest, send);
    if (name === 's' || name === 'status') return this.cmdStatus(peerId, send);
    if (name === 'stop') return this.cmdStop(peerId, send);
    if (name === 'last') return this.cmdLast(peerId, rest, send);
    if (name === 'clean') return this.cmdClean(peerId, send);
    if (name === 'balance') return this.cmdBalance(send);
    if (name === 'notebook') return this.cmdNotebook(send);
    if (name === 'reset') return this.cmdResetDispatch(send);
    if (name === 'id') return this.cmdId(peerId, send);

    const hid = aliases[name];
    if (hid) return rest ? this.cmdDirect(peerId, hid, rest, send, messageId) : this.cmdList(peerId, hid, send);

    return send(tr('unknownCommandHint', { name }));
  }

  // ---------- /h ----------
  async cmdList(peerId, rest, send) {
    if (!rest) {
      const lines = [tr('engines')];
      for (const hid of Object.keys(harnesses)) {
        if (!this.cfg[hid]?.enabled) {
          lines.push(tr('disabledEngine', { id: hid, label: harnesses[hid].label }));
          continue;
        }
        let n = '!';
        try {
          n = (await this.listAll(hid)).length;
        } catch {}
        lines.push(tr('sessionCount', { id: hid, label: harnesses[hid].label, n }));
      }
      lines.push('', tr('listHint', { commands: harnessIds.map((id) => '/h ' + id).join('  ') }));
      return send(lines.join('\n'));
    }

    const parts = rest.split(/\s+/);
    const hid = aliases[parts[0].toLowerCase()];
    if (!hid) return send(tr('chooseEngine', { engine: parts[0], choices: harnessIds.join(' / ') }));
    if (!this.cfg[hid]?.enabled) return send(tr('notEnabled', { hid }));

    // 列表晚于命令返回时，不要用旧结果覆盖用户后来发起的 /h
    const p = peer(peerId);
    const seq = (p.listSeq || 0) + 1;
    p.listSeq = seq;
    p.lastList = null;
    const all = await this.listAll(hid);
    if (!all.length) return send(tr('noSessions', { hid }));

    const scope = (parts[1] || '').toLowerCase();
    let page;
    let head;
    if (scope === 'all') {
      page = all.slice(0, ALL_CAP);
      head = tr('listAll', { hid, count: page.length, total: all.length });
    } else if (/^\d+$/.test(scope)) {
      const p = Math.max(1, parseInt(scope, 10));
      page = all.slice((p - 1) * PAGE, p * PAGE);
      head = tr('page', { hid, p, count: all.length });
    } else {
      page = all.slice(0, PAGE);
      head = tr('recent', { hid, count: page.length, total: all.length });
    }
    if (!page.length) return send(tr('emptyPage', { hid }));
    if ((p.listSeq || 0) !== seq) {
      // 晚到的旧页不要展示：用户看到的页和 lastList 必须一致
      return send(tr('listChanged'));
    }
    p.lastList = {
      harness: hid,
      items: page.map((x) => ({
        harness: x.harness,
        ...(x.desktopIndexed === false ? { desktopIndexed: false } : {}),
        id: x.id,
        cwd: x.cwd,
        title: x.title,
        readOnly: Boolean(x.readOnly),
        ...(x.source ? { source: x.source } : {}),
        ...(x.file ? { file: x.file } : {}),
        ...(x.configDir ? { configDir: x.configDir } : {}),
      })),
    };
    saveState();

    const lines = page.map((x, i) => {
      const t = x.mtime ? fmtTime(x.mtime) : '  --   ';
      const proj = shortPath(x.cwd) || '?';
      const mark = x.readOnly
        ? (allowedDesktop(this.cfg.agy, peerId, x) ? ' [App]' : tr('readOnly'))
        : x.source === 'desktop-code'
          ? tr('desktopCode')
          : x.preset && (this.cfg.dsh?.transport || 'acp') === 'headless'
            ? tr('noResume')
            : '';
      return `${i + 1}. ${t}  ${proj}  「${oneLine(x.title, 40)}」${mark}`;
    });
    lines.unshift(head + (scope === 'all' ? '' : tr('showAll', { hid })));
    lines.push('', tr('bindHint'));
    await send(lines.join('\n'));
  }

  // ---------- /u ----------
  async cmdUse(peerId, rest, send) {
    const p = peer(peerId);
    if (!rest) return send(this.bindingText(p));

    if (rest === '0') {
      this.bumpEpoch(p);
      p.binding = null;
      p.pending = null;
      p.forkNext = false;
      saveState();
      return send(tr('unbound'));
    }

    const n = parseInt(rest, 10);
    if (!p.lastList?.items?.length) return send(tr('listFirst'));
    if (!Number.isFinite(n) || n < 1 || n > p.lastList.items.length) {
      return send(tr('badIndex', { count: p.lastList.items.length }));
    }
    const item = p.lastList.items[n - 1];
    const binding = await this.bindListed(peerId, item);
    if (!binding) return send(tr('readOnlyNotice', { id: shortId(item.id) }) + tr('branchHint'));
    if (binding.source === 'desktop') {
      const access = this.desktop.access(this.cfg.agy, peerId, binding);
      return send(tr('desktopBound', { id: shortId(item.id) }) +
        (access.pending ? tr('desktopPending') : !access.connected ? tr('desktopOffline') : ''));
    }
    return send(
      tr('bound', { harness: item.harness, cwd: shortPath(item.cwd) || '?', id: shortId(item.id), title: oneLine(item.title, 50) }),
    );
  }

  // Both /u and the dispatcher use this path. Never turn a desktop ID into a CLI binding.
  async bindListed(peerId, item) {
    const p = peer(peerId);
    const epoch = p.epoch;
    const desktop = item.source === 'desktop';
    if (desktop) {
      if (!await verifyDesktopBinding(this.cfg.agy, peerId, item) || p.epoch !== epoch) return null;
    } else if (item.readOnly) return null;
    if (desktop && p.binding?.source === 'desktop' && p.binding.id === item.id &&
        p.binding.cwd === item.cwd && !p.pending && !p.forkNext) return p.binding;
    this.bumpEpoch(p);
    p.binding = {
      harness: item.harness,
      ...(desktop ? { source: 'desktop', readOnly: true } : {}),
      id: item.id,
      cwd: item.cwd,
      title: item.title,
      boundAt: Date.now(),
      ...(item.file ? { file: item.file } : {}),
      ...(item.configDir ? { configDir: item.configDir } : {}),
    };
    p.pending = null;
    p.forkNext = false;
    saveState();
    return p.binding;
  }

  // ---------- /new ----------
  async cmdNew(peerId, rest, send) {
    const p = peer(peerId);
    let hid = p.binding?.harness || this.cfg.defaultHarness;

    // /new [harness] [工作区名|路径]
    let pathArg = rest;
    const first = rest.split(/\s+/)[0]?.toLowerCase();
    if (rest && aliases[first]) {
      hid = aliases[first];
      pathArg = rest.slice(first.length).trim();
    }
    if (!this.cfg[hid]?.enabled) return send(tr('notEnabled', { hid }));

    let cwd = (hid === p.binding?.harness ? p.binding?.cwd : null) || this.cfg[hid].defaultCwd;
    let note = '';
    if (pathArg) {
      const r = resolveWorkspace(pathArg);
      if (!r.ok) {
        const choices = r.choices.length ? tr('workspaceChoices', { choices: r.choices.join(' / ') }) : '';
        return send(tr('noWorkspace', { name: pathArg, choices }));
      }
      cwd = r.path;
      if (r.title && r.title !== shortPath(r.path)) note = ` · ${r.title}`;
      if (!r.registered && hid === 'dsh') note += tr('noDshGroup');
    }
    // 允许根白名单只约束显式路径；配置里的 defaultCwd / 继承的 binding cwd 视为可信
    const roots = Array.isArray(this.cfg.dispatch?.allowedRoots) ? this.cfg.dispatch.allowedRoots : [];
    if (pathArg && roots.length) {
      const norm = (x) => path.resolve(String(x)).toLowerCase().replace(/[\\/]+$/, '');
      const target = norm(cwd);
      const okRoot = roots.some((root) => {
        const rr = norm(root);
        return target === rr || target.startsWith(rr + path.sep);
      });
      if (!okRoot) return send(tr('rootDenied', { roots: roots.join(' / ') }));
    }

    this.bumpEpoch(p);
    p.pending = { harness: hid, cwd };
    p.binding = null;
    saveState();
    return send(tr('newSession', { hid, cwd: shortPath(cwd) || cwd, note }));
  }

  // ---------- /fork ----------
  async cmdFork(peerId, send) {
    const p = peer(peerId);
    if (!p.binding) return send(tr('bindForFork'));
    if (!harnessCapabilities(p.binding.harness, this.cfg).includes('session.fork')) {
      return send(tr('noFork', { engine: p.binding.harness }));
    }
    this.bumpEpoch(p);
    p.forkNext = true;
    saveState();
    return send(
      tr('fork', { id: shortId(p.binding.id) }),
    );
  }

  // ---------- /stopbg ----------
  async cmdStopBg(peerId, send) {
    const p = peer(peerId);
    if (!p.binding) return send(tr('bindFirst'));
    if (p.binding.harness !== 'cc') return send(tr('noBackground'));
    const id = p.binding.id;
    const hit = await this.ccBusy(this.cfg.cc, id);
    if (!hit) return send(tr('noBackgroundRun', { id: shortId(id) }));

    const child = spawn(this.cfg.cc.command, [...(this.cfg.cc.commandArgs || []), 'stop', hit.id || shortId(id)], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const { stdout, stderr, code } = await collect(child);
    const msg = (stdout || stderr).trim().split('\n').slice(0, 3).join('\n');
    if (code !== 0) return send(tr('stopFailed', { code, detail: truncate(msg, 300) }));
    return send(tr('stoppedBackground', { id: shortId(id) }));
  }

  // ---------- /engine ----------
  async cmdEngine(peerId, rest, send) {
    this.cfg.dispatch = this.cfg.dispatch || {};
    const d = this.cfg.dispatch;
    const arg = String(rest || '').trim();
    if (!arg) {
      const m = buildSelfMeta(this.cfg);
      const modeText = d.enabled ? tr('enabledMode', { engine: m.harness, model: m.model, effort: m.effort }) : tr('disabledMode');
      const lines = [
        tr('mode', { mode: modeText }),
        tr('imageSupport', { cap: tr(m.imageGen ? 'builtinDrawing' : 'noDrawing') }),
        tr('style', { style: tr(m.hasPersona ? 'persona' : 'neutral') }),
        tr('enabledEngines', { engines: m.enabledHarnesses.join(' / ') || tr('noEngines') }),
        tr('engineUsage'),
      ];
      return send(lines.join('\n'));
    }

    const parts = arg.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    if (cmd === 'off' || cmd === 'disable' || cmd === '关') {
      d.enabled = false;
      patchDispatchConfig({ enabled: false });
      return send(tr('engineOff'));
    }
    if (cmd === 'on' || cmd === 'enable' || cmd === '开') {
      d.enabled = true;
      patchDispatchConfig({ enabled: true });
      const m = buildSelfMeta(this.cfg);
      return send(tr('engineOn', { engine: m.harness, model: m.model }));
    }

    const target = cmd === 'claude' ? 'cc' : cmd === 'antigravity' ? 'agy' : cmd;
    if (!harnessCapabilities(target, this.cfg).includes('dispatch.frontend')) {
      return send(tr('unsupportedDispatcher'));
    }
    if (!this.cfg[target]?.enabled) {
      return send(tr('disabledDispatcher', { target }));
    }
    if (target === 'agy' && isGroupPeer(peerId)) {
      return send(tr('groupSwitch'));
    }

    const modelArg = parts.slice(1).join(' ').trim();
    const patch = { enabled: true, harness: target };
    d.enabled = true;
    d.harness = target;
    if (target === 'agy' && modelArg) {
      d.model = modelArg;
      patch.model = modelArg;
    }
    patchDispatchConfig(patch);
    const m = buildSelfMeta(this.cfg);
    return send(
      tr('engineChanged', { engine: m.harness, model: m.model, cap: tr(m.imageGen ? 'canDraw' : 'textOnly') }),
    );
  }

  // ---------- /model（当前绑定会话临时覆盖模型，不改全局配置） ----------
  async cmdModel(peerId, rest, send) {
    const p = peer(peerId);
    const slot = p.binding || p.pending;
    if (slot?.source === 'desktop') return send('请在桌面原会话调整模型和推理强度。');
    if (!slot) {
      return send(tr('modelBind'));
    }
    const hid = slot.harness;
    if (!harnessCapabilities(hid, this.cfg).includes('model.select')) {
      return send(tr('dshPreset'));
    }
    const arg = String(rest || '').trim();
    if (!arg) {
      const cur = slot.model || tr('defaultModel', { model: this.cfg[hid]?.model || tr('useGlobal') });
      const lines = [tr('currentModel', { hid, cur })];
      if (hid === 'cc') {
        const { defaultModel, models } = discoverCcModels(this.cfg.cc);
        if (models.length) {
          lines.push(tr('ccModels', { models: models.join(' / '), suffix: defaultModel ? tr('defaultSuffix', { defaultModel }) : '' }));
        }
      }
      lines.push(tr('modelUsage'));
      return send(lines.join('\n'));
    }
    const low = arg.toLowerCase();
    if (low === 'default' || low === 'reset' || low === 'clear' || arg === '默认' || arg === '重置') {
      delete slot.model;
      saveState();
      return send(tr('modelReset', { hid }));
    }
    slot.model = arg;
    saveState();
    return send(tr('modelSet', { hid, model: slot.model }));
  }

  // ---------- /effort（当前绑定会话临时覆盖推理强度，支持 cc / codex） ----------
  async cmdEffort(peerId, rest, send) {
    const p = peer(peerId);
    const slot = p.binding || p.pending;
    if (slot?.source === 'desktop') return send('请在桌面原会话调整模型和推理强度。');
    if (!slot) {
      return send(tr('effortBind'));
    }
    const hid = slot.harness;
    if (!harnessCapabilities(hid, this.cfg).includes('model.effort')) {
      return send(tr('unsupportedEffort', { hid }));
    }
    const arg = String(rest || '').trim();
    if (!arg) {
      return send(
        tr('effortValue', { hid, value: slot.effort || tr('defaultValue') }),
      );
    }
    const map = { low: 'low', 低: 'low', medium: 'medium', 中: 'medium', high: 'high', 高: 'high' };
    const low = arg.toLowerCase();
    if (low === 'default' || low === 'reset' || low === 'clear' || arg === '默认' || arg === '重置') {
      delete slot.effort;
      saveState();
      return send(tr('effortReset', { hid }));
    }
    const val = map[low] || map[arg];
    if (!val) {
      return send(tr('effortUsage'));
    }
    slot.effort = val;
    saveState();
    return send(tr('effortSet', { hid, val }));
  }

  // ---------- /handoff（/交接） ----------
  async cmdHandoff(peerId, rest, send) {
    try {
      sweepConsumedWorkspaceRules(this.cfg, this.log);
    } catch {}
    const p = peer(peerId);
    const arg = String(rest || '').trim();
    const parts = arg ? arg.split(/\s+/) : [];
    const sub = (parts[0] || '').toLowerCase();

    if (sub === 'clear' || sub === 'clean' || sub === '清除' || sub === '清空') {
      const wsArg = parts.slice(1).join(' ').trim();
      let ws = p.binding?.cwd || '';
      if (wsArg) {
        const r = resolveWorkspace(wsArg);
        if (!r.ok) return send(tr('clearBadWorkspace', { workspace: wsArg }));
        ws = r.path;
        const roots = Array.isArray(this.cfg.dispatch?.allowedRoots) ? this.cfg.dispatch.allowedRoots.filter(Boolean) : [];
        if (roots.length) {
          const norm = (x) => path.resolve(String(x)).toLowerCase().replace(/[\\/]+$/, '');
          const target = norm(ws);
          if (!roots.some((root) => target === norm(root) || target.startsWith(norm(root) + path.sep))) {
            return send(tr('clearDenied'));
          }
        }
      }
      if (!ws) return send(tr('clearNeedsWorkspace'));
      const res = clearWorkspaceHandoff(ws);
      if (!res.ok) return send(tr('clearFailed', { error: res.error }));
      if (!res.existed) return send(tr('noRule', { workspace: shortPath(ws) || ws }));
      return send(tr('cleared', { path: res.path }));
    }

    if (sub === 'unlink' || sub === '解绑兄弟' || sub === '解除配对' || sub === '解绑') {
      const targetId = parts[1] || p.binding?.id || '';
      if (!targetId) {
        return send(tr('unlinkNeedsId'));
      }
      const res = removePair(targetId);
      if (!res.ok) {
        return send(tr('noPair', { id: shortId(targetId) }));
      }
      if (p.binding && (String(p.binding.id) === String(res.removed.branchId) || String(p.binding.id) === String(res.removed.desktopId))) {
        delete p.binding.handoff;
        saveState();
      }
      return send(
        tr('unlinked', { desktop: shortId(res.removed.desktopId), engine: res.removed.branchHarness, id: shortId(res.removed.branchId) }),
      );
    }

    if (p.binding) {
      const b = p.binding;
      const pair = getPairByBranch(b.id);
      const full = readFullTranscript(this.cfg, b, { includeTools: true });
      if (!full.ok) {
        if (full.schemaMismatch) this.log(`[handoff] ${full.error}`);
        return send(tr('noTranscript', { error: full.error }));
      }
      if (!full.turns.length) {
        return send(tr('noTurns'));
      }
      const syncWs = pair?.workspace || b.cwd;
      const sync = writeReturnHandoff(this.cfg, {
        workspace: syncWs,
        branchItem: b,
        sourceItem: b.handoff || pair || null,
        turns: full.turns,
        sourceFile: full.sourceFile || '',
        allowWorkspaceRule: b.handoff ? b.handoff.allowWorkspaceRule !== false : pair ? pair.allowWorkspaceRule !== false : true,
      });
      const lines = [
        tr('exported', { engine: b.harness, workspace: shortPath(syncWs) || '?', id: shortId(b.id), count: sync.turnCount, size: fmtSize(sync.bytes) }),
      ];
      if (pair) {
        lines.push(
          tr('paired', { desktop: shortId(pair.desktopId), count: pair.desktopSyncedTurns || 0 }),
        );
      }
      if (sync.workspaceRulePath) {
        lines.push(tr('rulePath', { path: sync.workspaceRulePath }));
        if (sync.gitExcluded) lines.push(tr('excluded'));
        lines.push(tr('resumeDesktop'));
      } else {
        lines.push(tr('noRuleWritten'));
      }
      lines.push(tr('backup', { path: sync.mirrorPath }));
      return send(lines.join('\n'));
    }

    const list = listHandoffs();
    if (!list.length) {
      return send(tr('noHistory'));
    }
    const lines = [tr('history')];
    for (let i = 0; i < Math.min(8, list.length); i++) {
      const it = list[i];
      lines.push(`${i + 1}. ${fmtTime(it.mtime)}  ${it.name}（${fmtSize(it.size)}）`);
      lines.push(`   ${it.path}`);
    }
    lines.push('', tr('clearHint'));
    return send(lines.join('\n'));
  }

  async cmdDesktopReview(peerId, send) {
    const b = peer(peerId).binding;
    const access = this.desktop.access(this.cfg.agy, peerId, b);
    if (!access?.authorized) return send(tr('desktopReviewUnavailable'));
    const card = await this.desktop.review?.(peerId, b);
    if (card && peer(peerId).binding === b && allowedDesktop(this.cfg.agy, peerId, b)) return send(card);
    const run = this.runsFor(peerId).find(r => r.desktop && r.key === 'agy:' + b.id);
    const stage = run?.activities.at(-1);
    const label = tr('desktopReviewScope', { project: shortPath(b.cwd), id: shortId(b.id) });
    if (!run && !access.pending) return send(label + tr('desktopReviewIdle'));
    const state = stage === '等待桌面审批' ? tr('desktopReviewExplicit')
      : stage === '等待工具结果' ? tr('desktopReviewPossible') : tr('desktopReviewUnknown');
    return send(label + state + tr('desktopReviewWhere'));
  }

  // ---------- /s ----------
  async cmdStatus(peerId, send) {
    const p = peer(peerId);
    const lines = [this.bindingText(p)];
    const access = this.desktop.access(this.cfg.agy, peerId, p.binding);
    if (access && !access.authorized) lines.push(tr('desktopRevoked'));
    else if (access && !access.connected) lines.push(tr('desktopOffline').trim());
    const runs = this.runsFor(peerId);
    if (!runs.length && this.desktop.pending(this.cfg.agy, peerId, p.binding)) {
      return this.runDesktop(peerId, p.binding, '', send, [], null, true);
    }
    if (runs.length) {
      const head = runs[0];
      const secs = Math.round((Date.now() - head.since) / 1000);
      const act = head.activities?.length ? tr('recentActivity', { activity: head.activities.join(' → ') }) : '';
      lines.push(tr('running', { label: head.label, secs, act, queue: runs.length > 1 ? tr('queue', { count: runs.length - 1 }) : '' }));
    } else {
      lines.push(tr('idle'));
    }
    const h = await systemHealth().catch(() => null);
    if (h) {
      const parts = [];
      if (h.cpu) parts.push(`CPU ${h.cpu}`);
      if (h.mem) parts.push(tr('memory', { mem: h.mem }));
      if (h.power) parts.push(tr('power', { power: h.power.replace(/^插电/, tr('powerAC')).replace(/^电池/, tr('powerBattery')) }));
      if (parts.length) lines.push(tr('host', { info: parts.join(' · ') }));
      if (h.disks?.length) lines.push(tr('disks', { disks: h.disks.map((disk) => disk.replace(/剩$/, tr('diskFree'))).join(' / ') }));
      if (h.topProcs?.length) lines.push(tr('processes', { processes: h.topProcs.join(isEnglish() ? ', ' : '、') }));
    }
    return send(lines.join('\n'));
  }

  // ---------- /stop ----------
  async cmdStop(peerId, send) {
    const runs = this.runsFor(peerId);
    if (!runs.length) return send(tr('nothingRunning'));
    for (const r of runs) {
      r.stopped = true;
      r.ac.abort();
    }
    if (runs.some(r => r.desktop)) return send('已停止等待。已领取的消息可能仍在桌面执行，可用 /s 核对结果。');
    const label = runs[runs.length - 1].label;
    return send(tr('stopped', { label, queue: runs.length > 1 ? tr('stoppedQueue', { count: runs.length - 1 }) : '' }));
  }

  // ---------- /last ----------
  async cmdLast(peerId, rest, send) {
    const p = peer(peerId);
    if (!p.lastOut || !fs.existsSync(p.lastOut)) return send(tr('noLast'));
    const mode = String(rest || '').trim().toLowerCase();
    if (mode === 'file' || mode === '文件') {
      const sendFile = this.fileSenders.get(peerId);
      if (!sendFile) return send(tr('noSend'));
      const name = path.basename(p.lastOut);
      try {
        await sendFile(p.lastOut, name);
        return send(tr('sentLast', { name }));
      } catch (e) {
        return send(tr('sendLastFailed', { error: e.message || e }));
      }
    }
    const t = fs.readFileSync(p.lastOut, 'utf8');
    const cap = Math.max(this.cfg.replyLimit * 2, 3000);
    return send(truncate(t, cap));
  }

  // ---------- /换页 ----------
  async cmdResetDispatch(send) {
    if (!this.cfg.dispatch?.enabled) {
      return send(tr('commandsOnly'));
    }
    const cur = loadDispatch();
    const hid = this.cfg.dispatch?.harness || 'cc';
    // 代次 +1：在跑的一轮结束时会比对代次，不会把旧 sessionId 写回
    saveDispatchSession(hid, null, (cur.epoch || 0) + 1, 0);
    return send(say('pageReset'));
  }

  // ---------- /本子 ----------
  async cmdNotebook(send) {
    const profile = loadProfile();
    const m = loadMemory();
    const open = m.todos.filter((x) => !x.done);
    const done = m.todos.filter((x) => x.done);
    const lines = [tr('notebook'), ''];
    lines.push(tr('about', { profile: profile.length ? profile.join(isEnglish() ? ', ' : '；') : tr('noItems') }));
    lines.push(tr('preferences', { prefs: m.prefs.length ? m.prefs.join(isEnglish() ? ', ' : '；') : tr('noItems') }));
    lines.push(tr('doing', { doing: m.doing.length ? m.doing.join(isEnglish() ? ', ' : '；') : tr('noItems') }));
    if (open.length) {
      lines.push(tr('todos'));
      for (const t of open) {
        const due = t.dueAt ? ` · ${new Date(t.dueAt).toLocaleString(isEnglish() ? 'en-US' : 'zh-CN', { hour12: false })}` : '';
        lines.push(`  [${t.id}] ${t.text}${due}`);
      }
    } else {
      lines.push(tr('noTodos'));
    }
    if (done.length) lines.push(tr('doneCount', { count: done.length }));
    return send(lines.join('\n'));
  }

  // ---------- /余额 ----------
  async cmdBalance(send) {
    const res = await readAllBalances(this.cfg);
    return send(formatBalanceReport(res));
  }

  // ---------- /clean ----------
  async cmdClean(peerId, send) {
    const p = peer(peerId);
    const cwd = p.pending?.cwd || p.binding?.cwd;
    if (!cwd) return send(tr('noInbox'));
    const dir = path.join(cwd, '.relay-inbox');
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return send(tr('inboxCleared', { cwd: shortPath(cwd) || cwd }));
    } catch (e) {
      return send(tr('inboxFailed', { error: e.message }));
    }
  }

  // ---------- /id ----------
  async cmdId(peerId, send) {
    const p = peer(peerId);
    if (p.pending) return send(tr('pendingNew', { hid: p.pending.harness, cwd: p.pending.cwd }));
    if (!p.binding) return send(tr('noBinding'));
    const b = p.binding;
    return send(`${b.harness}\nid: ${b.id}\ncwd: ${b.cwd || '?'}`);
  }

  // ---------- /<harness> <n> <text> ----------
  async cmdDirect(peerId, hid, rest, send, messageId) {
    const m = rest.match(/^(\d+)\s+([\s\S]+)$/);
    if (!m) {
      const p = peer(peerId);
      if (p.binding?.harness === hid && rest) return this.toBound(peerId, rest, send, [], messageId);
      return send(tr('directUsage', { engine: hid, id: hid }));
    }
    const n = parseInt(m[1], 10);
    const text = m[2].trim();
    const p = peer(peerId);
    if (!p.lastList || p.lastList.harness !== hid) return send(tr('showListFirst', { hid }));
    const item = p.lastList.items[n - 1];
    if (!item) return send(tr('badIndex', { count: p.lastList.items.length }));
    if (allowedDesktop(this.cfg.agy, peerId, item)) return send(tr('desktopBindFirst', { n }));
    if (item.readOnly) {
      return send(
        tr('readOnlyDirect', { id: shortId(item.id) }) +
          tr('directHandoff'),
      );
    }
    return this.runOn(peerId, { ...item, harness: hid }, text, send, false);
  }

  async runDesktop(peerId, item, text, send, attachments, messageId, checkOnly = false) {
    if (attachments.length) return send('桌面原会话暂时只支持纯文本，附件和本条消息均未发送。');
    if (!allowedDesktop(this.cfg.agy, peerId, item))
      return send('原会话接续已关闭或未授权，未发送。可用 /u 0 解绑或手动接力。');
    const key = 'agy:' + item.id;
    const epoch = peer(peerId).epoch;
    const current = () => peer(peerId).epoch === epoch && peer(peerId).binding === item;
    const ac = new AbortController();
    const rec = this.startRun(peerId, { key, label: 'Antigravity App · ' + shortId(item.id), ac });
    rec.desktop = true;
    const timer = setTimeout(() => ac.abort(), this.cfg.runTimeoutMs || 1800000);
    const active = () => current() && !ac.signal.aborted;
    const notify = async message => {
      if (!active() || !allowedDesktop(this.cfg.agy, peerId, item)) return;
      try { await send(message); } catch { this.log('[desktop] progress delivery failed'); }
    };
    const activity = (stage, urgent) => {
      this.recordActivity(rec, stage);
      if (urgent) {
        rec.reviewHinted = true;
        void notify(tr('desktopReviewExplicit') + tr('desktopReviewWhere'));
      }
    };
    this.recordActivity(rec, '排队中');
    let out;
    try {
      await enqueue(key, async () => {
        if (!active()) return;
        this.startProgress(rec, notify);
        const deliver = async reply => {
          if (!active()) throw new Error('binding changed');
          if (await send(reply) === false) throw new Error('delivery failed');
        };
        if (this.desktop.pending(this.cfg.agy, peerId, item)) {
          activity('核对上轮');
          const restored = await this.desktop.recover(this.cfg.agy, peerId, item, active, async reply => {
            const note = checkOnly ? '已找回上轮答复。' : '已找回上轮答复。本条新消息未发送，仍需要时请另发。';
            await deliver(note + '\n' + reply);
          });
          if (restored) return;
        }
        if (checkOnly) {
          out = '没有待核对的桌面投递。';
          return;
        }
        await this.desktop.run(this.cfg.agy, peerId, item, text, active, { messageId, activity, deliver,
          notify: message => { rec.reviewHinted = true; return notify(message); } });
      }, this.cfg.maxQueue || 3);
    } catch (e) {
      out = e.code === 'queue-full' ? '桌面会话队列已满，未发送。' :
        e.code || e instanceof SyntaxError ? '桌面接续异常，请检查投递状态，勿重复发送。' : e.message;
      if (!checkOnly && rec.activities.includes('核对上轮')) out = '本条消息未发送。' + out;
    } finally {
      clearTimeout(timer);
      this.finish(rec);
    }
    if (!rec.stopped && current()) {
      if (ac.signal.aborted) return send('桌面等待超时，已停止等待。可用 /s 核对结果，请勿重复投递。');
      if (out) return send(out);
    }
  }

  // ---------- 发往当前绑定 ----------
  async toBound(peerId, text, send, attachments = [], messageId) {
    const p = peer(peerId);
    // 另一条消息正在开新会话：等它绑上来，把这条转给它，而不是另开一个
    if (this.pendingClaims.has(peerId)) {
      // 首轮可能要几分钟：等它绑上来再转发，而不是 30 秒就丢消息
      const start = Date.now();
      const deadline = start + (this.cfg.queueWaitMs ?? 600000);
      let told = false;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 500));
        const b = peer(peerId).binding;
        if (b) {
          if (b.source === 'desktop') return this.runDesktop(peerId, b, text, send, attachments, messageId);
          return this.runOn(
            peerId,
            {
              harness: b.harness,
              id: b.id,
              cwd: b.cwd,
              title: b.title,
              ...(b.file ? { file: b.file } : {}),
              ...(b.configDir ? { configDir: b.configDir } : {}),
              ...(b.model ? { model: b.model } : {}),
              ...(b.effort ? { effort: b.effort } : {}),
            },
            text,
            send,
            false,
            false,
            attachments,
          );
        }
        if (!this.pendingClaims.has(peerId)) break;
        if (!told && Date.now() - start > 30000) {
          told = true;
          try {
            await send(tr('starting'));
          } catch {}
        }
      }
      return send(tr('notStarted'));
    }
    if (p.pending) {
      // 抢占 pending：连发两条时只有一条能开新会话
      const pend = p.pending;
      this.pendingClaims.add(peerId);
      p.pending = null;
      saveState();
      const hid = pend.harness;
      const id = hid === 'cc' ? harnesses.cc.newId() : null;
      try {
        return await this.runOn(
          peerId,
          {
            harness: hid,
            id,
            cwd: pend.cwd,
            title: '新会话',
            ...(pend.model ? { model: pend.model } : {}),
            ...(pend.effort ? { effort: pend.effort } : {}),
          },
          text,
          send,
          true,
          false,
          attachments,
        );
      } finally {
        this.pendingClaims.delete(peerId);
      }
    }
    if (!p.binding) {
      if (this.cfg.dispatch?.enabled) return this.runDispatcher(peerId, text, send, attachments);
      return send(tr('noSession'));
    }
    const b = p.binding;
    if (b.source === 'desktop') return this.runDesktop(peerId, b, text, send, attachments, messageId);
    const fork = !!p.forkNext;
    return this.runOn(
      peerId,
      {
        harness: b.harness,
        id: b.id,
        cwd: b.cwd,
        title: b.title,
        ...(b.file ? { file: b.file } : {}),
        ...(b.configDir ? { configDir: b.configDir } : {}),
        ...(b.model ? { model: b.model } : {}),
        ...(b.effort ? { effort: b.effort } : {}),
      },
      text,
      send,
      false,
      fork,
      attachments,
    );
  }

  // ---------- /yxj（回前台） ----------
  async cmdYxj(peerId, send) {
    if (!this.cfg.dispatch?.enabled) {
      return send(tr('homeDisabled'));
    }
    const p = peer(peerId);
    if (!p.binding && !p.pending) return send(tr('alreadyHome'));
    const was = p.binding;
    this.bumpEpoch(p);
    p.binding = null;
    p.pending = null;
    p.forkNext = false;
    saveState();
    return send(
      was ? tr('backFrom', { engine: was.harness, cwd: shortPath(was.cwd) || '?', id: shortId(was.id) }) : tr('back'),
    );
  }

  // ---------- 前台会话 ----------
  async runDispatcher(peerId, text, send, attachments = []) {
    const d = this.cfg.dispatch;
    if (!d?.enabled) return send(tr('noSession'));

    // 附件落在前台自己的工作区，她自己 Read
    let prompt = text;
    if (attachments.length) {
      let inbox = [];
      try {
        inbox = this.saveAttachments(d.cwd, attachments);
      } catch (e) {
        return send(tr('saveFailed', { error: e.message }));
      }
      const lines = inbox.map((f) => `[附件] ${f.rel} (${fmtSize(f.size)})`);
      const chName = describeChannel(peerId);
      prompt = `${text ? text + '\n\n' : ''}对方从${chName}发来 ${inbox.length} 个附件，在当前工作区：\n${lines.join(
        '\n',
      )}\n（用只读工具打开查看，别问路径）`;
    }

    // 转述回执放在用户消息开头：系统提示末尾的一行模型容易忽略
    const tnote = takeTransferNote(peerId);
    if (tnote) prompt = tnote + prompt;

    const hid = d.harness || 'cc';
    const h = harnesses[hid];
    if (!h) return send(tr('unknownDispatcher', { hid }));
    if (!this.cfg[hid]?.enabled) {
      return send(tr('dispatcherDisabled', { hid }));
    }
    // 合规保护：agy 订阅仅限本人私聊使用，禁止群聊共享
    if (hid === 'agy' && isGroupPeer(peerId)) {
      return send(tr('groupDenied'));
    }

    const label = tr('dispatcher') + (hid === 'agy' ? ' (agy)' : '');

    const activity = await this.buildActivity();
    // 前台不立刻回 ack：ACK 由 startProgress 在超时后补，否则像客服工单。

    const t0 = Date.now();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.cfg.runTimeoutMs || 1800000);
    const rec = this.startRun(peerId, { key: 'dispatch', label, ac });
    this.startProgress(rec, send);

    let res;
    try {
      // 全局一把锁：连发三条时排队，不会并起三个进程
      // 会话 id 在锁内读取，避免空状态时各生成一个新 uuid 而分叉
      res = await enqueue(
        'dispatch',
        async () => {
          if (ac.signal.aborted) return { text: '', code: -1, aborted: true };
          if (hid === 'agy') {
            writeDispatchPeer(peerId);
            ensureAgyDispatchWorkspace(this.cfg);
          }
          // A queued turn may start after a grant was removed or the Sidecar disconnected.
          const opt = this.cfg.agy?.desktopRelay;
          const hint = opt?.enabled && Array.isArray(opt.grants) && opt.grants.some(g => g?.peer === peerId)
            ? '【桌面接续】' + (this.desktop.connected ? '已连接' : '未收到近期连接') +
              '。按 relay_list_sessions 的 desktopAccess 核对当前授权。\n' : '';
          const cfg = dispatcherCfg(this.cfg, peerId, activity + hint);
          const finalPrompt = cfg._dynamicContext ? cfg._dynamicContext + prompt : prompt;
          const st = loadDispatch();
          const epoch = st.epoch || 0;
          const prevId = getDispatchSessionId(st, hid);
          const fresh = !prevId;
          const sessionId = prevId || (hid === 'cc' ? harnesses.cc.newId() : null);
          this.log(`[dispatch:${hid}] 开跑 ${shortId(sessionId || 'new')}${fresh ? '(新)' : ''} ← ${oneLine(prompt, 40)}`);
          const r = await h.run(cfg, { sessionId, cwd: d.cwd, text: finalPrompt, fresh, signal: ac.signal });
          this.log(
            `[dispatch:${hid}] 完成 ${shortId(r.sessionId || sessionId || '-')} · ${Math.round((Date.now() - t0) / 1000)}s`,
          );
          // 这一轮期间若发生 /换页（epoch +1），不许把旧 sessionId 写回
          const now = loadDispatch();
          if (r.sessionId && (now.epoch || 0) === epoch) {
            saveDispatchSession(hid, r.sessionId, epoch, fresh ? 0 : now.warnedMB || 0);
          }
          return r;
        },
        this.cfg.maxQueue || 3,
      );
    } catch (e) {
      clearTimeout(timer);
      this.finish(rec);
      if (e.code === 'queue-full') return send(say('queueFull', { max: this.cfg.maxQueue }));
      return send(tr('dispatcherFailed', { error: e.message || e }));
    }
    clearTimeout(timer);
    this.finish(rec);
    if (ac.signal.aborted) return send(say('aborted'));

    const out = stripAnsi(res.text || '').trim();
    if (!out) {
      const tail = (res.stderr || '').split('\n').slice(-6).join('\n');
      return send(tr('dispatcherEmpty', { detail: res.code ? tr('exitDetail', { code: res.code }) : '', tail: truncate(tail, 400) }));
    }
    await send(out);
    if (hid === 'cc') await this.warnContextIfNeeded(res.sessionId, send);
    return;
  }

  /** 前台会话文件大小（MB） */
  dispatchSessionSize(sessionId) {
    if (!sessionId) return 0;
    const enc = String(this.cfg.dispatch?.cwd || '').replace(/[^A-Za-z0-9]/g, '-');
    const f = path.join(this.cfg.cc.projectsDir, enc, `${sessionId}.jsonl`);
    try {
      return fs.statSync(f).size / 1048576;
    } catch {
      return 0;
    }
  }

  async warnContextIfNeeded(sessionId, send) {
    const limit = this.cfg.dispatch?.maxContextMB || 5;
    const mb = this.dispatchSessionSize(sessionId);
    if (!mb || mb < limit) return;
    const cur = loadDispatch();
    if (cur.warnedMB && mb - cur.warnedMB < 1) return; // 每涨 1MB 才提一次
    saveDispatch({ ...cur, warnedMB: mb });
    await send(say('contextFull', { mb: mb.toFixed(1) }));
  }

  // ---------- 执行 ----------
  async runOn(peerId, item, text, send, fresh, fork = false, attachments = []) {
    const hid = item.harness;
    const h = harnesses[hid];
    const cfg = this.cfg[hid];
    const key = `${hid}:${item.id || 'new'}`;
    const label = `${hid} · ${shortPath(item.cwd) || '?'} · ${fresh ? tr('newLabel') : shortId(item.id)}`;

    // CC 拒绝 resume 后台正在跑的会话，先查一下，别等它报错
    if (hid === 'cc' && !fresh && !fork) {
      const busy = await this.ccBusy(cfg, item.id);
      if (busy) {
        const msg = this.busyText(item, busy);
        await send(msg);
        return { ok: false, error: msg };
      }
    }

    // dsh 的 headless runner 只认没有 agent preset 的会话（relay 自己建的）
    if (hid === 'dsh' && !fresh) {
      const chk = await h.checkAdoptable(cfg, item.id);
      if (!chk.ok) {
        const msg =
          tr('dshUnable', { reason: chk.reason }) +
          tr('dshNew', { cwd: shortPath(item.cwd) || '' }) +
          tr('dshAlternative');
        await send(msg);
        return { ok: false, error: msg };
      }
    }

    // 附件落在会话 cwd 下，模型才读得到（dsh 的 ACP 不支持附加目录）
    let promptText = text;
    let inbox = [];
    if (attachments.length) {
      const baseCwd = item.cwd || cfg.defaultCwd;
      try {
        inbox = this.saveAttachments(baseCwd, attachments);
      } catch (e) {
        const msg = tr('attachmentFailed', { error: e.message });
        await send(msg);
        return { ok: false, error: msg };
      }
      const lines = inbox.map((f) => `[附件] ${f.rel} (${fmtSize(f.size)})`);
      const chName = describeChannel(peerId);
      promptText = `${text ? text + '\n\n' : ''}用户从${chName}发来 ${inbox.length} 个附件，已保存在当前工作区：\n${lines.join(
        '\n',
      )}\n（需要时用 Read 打开）`;
    }

    // 1 对 1 同向持久兄弟前置自动增量同步（在家 → 再出门）：
    // 直接绑回老兄弟聊天时，自动只读抓取桌面原会话水位线之后的新增对话前置注入；无新增则 0 开销。
    let pendingWatermark = null;
    let syncedDeltaCount = 0;
    const siblingPairBefore = !fresh && !fork && !item._skipAutoDelta && item.id ? getPairByBranch(item.id) : null;
    if (
      siblingPairBefore &&
      siblingPairBefore.workspace &&
      (!item.cwd || normPath(siblingPairBefore.workspace) === normPath(item.cwd))
    ) {
      try {
        const srcFull = readFullTranscript(
          this.cfg,
          {
            harness: siblingPairBefore.desktopHarness || 'agy',
            id: siblingPairBefore.desktopId,
            cwd: siblingPairBefore.workspace,
            source: 'desktop',
          },
          { includeTools: true },
        );
        if (srcFull.schemaMismatch) {
          this.log(`[handoff] 桌面源会话解析异常：${srcFull.error}`);
        } else if (srcFull.ok && srcFull.turns.length) {
          const deltaTurns = sliceDeltaTurns(srcFull.turns, siblingPairBefore);
          if (deltaTurns.length > 0) {
            const builtDelta = await buildDeltaSyncPrompt(this.cfg, {
              pair: siblingPairBefore,
              deltaTurns,
              userMessage: promptText,
            });
            if (builtDelta.ok && builtDelta.deltaCount > 0) {
              promptText = builtDelta.prompt;
              pendingWatermark = computeWatermark(srcFull.turns);
              syncedDeltaCount = builtDelta.deltaCount;
            }
          }
        }
      } catch (e) {
        this.log(`[handoff] 前置增量同步跳过：${e.message || e}`);
      }
    }

    const epoch0 = peer(peerId).epoch || 0; // 本轮开始时用户选定的绑定代次
    await send(`${say('ack')} ${label}`);

    const t0 = Date.now();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.cfg.runTimeoutMs || 1800000);
    const rec = this.startRun(peerId, { key, label, ac });
    this.log(`[run] ${label} ← ${oneLine(text, 40)}`);
    this.startProgress(rec, send);

    if (ac.signal.aborted) {
      clearTimeout(timer);
      this.finish(rec);
      const msg = say('aborted');
      await send(msg);
      return { ok: false, error: 'aborted' };
    }

    let res;
    try {
      res = await enqueue(
        key,
        () =>
          ac.signal.aborted
            ? { text: '', code: -1, aborted: true }
            : h.run(cfg, {
                sessionId: item.id,
                cwd: item.cwd,
                text: promptText,
                fresh,
                fork,
                signal: ac.signal,
                onActivity: (label) => this.recordActivity(rec, label),
                ...(item.configDir ? { configDir: item.configDir } : {}),
                ...(item.model ? { model: item.model } : {}),
                ...(item.effort ? { effort: item.effort } : {}),
              }),
        this.cfg.maxQueue || 3,
      );
    } catch (e) {
      clearTimeout(timer);
      this.finish(rec);
      if (e.code === 'queue-full') {
        const msg = say('queueFull', { max: this.cfg.maxQueue });
        await send(msg);
        return { ok: false, error: 'queue-full' };
      }
      this.log('[run] 异常', String(e?.stack || e));
      const msg = tr('taskError', { error: e.message || e });
      await send(msg);
      return { ok: false, error: msg };
    }
    clearTimeout(timer);
    this.finish(rec);

    if (ac.signal.aborted) {
      if (!rec.stopped) await send(`${say('aborted')}${tr('timedOut')}`);
      return { ok: false, error: rec.stopped ? 'stopped' : 'timeout' };
    }
    const secs = Math.round((Date.now() - t0) / 1000);

    let out = stripAnsi(res.text || '').trim();
    const errText = (res.stderr || '') + '\n' + out;
    if (/running in the background/i.test(errText)) {
      const msg = this.busyText(item, { kind: 'background', state: 'working' });
      await send(msg);
      return { ok: false, error: msg };
    }
    if (res.isError || (res.code !== 0 && !out)) {
      const rawDetail = out || (res.stderr || '').split('\n').slice(-8).join('\n');
      const isToolDef422 = /unknown variant [`'"]?tool_definition[`'"]?/i.test(errText);
      const hint = isToolDef422
        ? tr('incompatibleHint')
        : '';
      const msg = `${say('failed', { code: res.code || 'API' })}\n${truncate(rawDetail, 600) || tr('noOutput')}${hint}`;
      await send(msg);
      const shortErr = isToolDef422
        ? tr('incompatible')
        : truncate(rawDetail, 260) || tr('exitCode', { code: res.code });
      return { ok: false, error: shortErr };
    }
    if (!out) out = tr('noOutput');
    // 任意会话跑完（含新建/分支接力/续接）立刻清掉该引擎的 30s 列表缓存，确保新会话和最新 mtime 立即可见
    this.cache.delete(hid);

    const p = peer(peerId);
    let note = '';
    const bindingChanged = () => (p.epoch || 0) !== epoch0;
    if (fresh) {
      if (bindingChanged()) {
        // 期间用户 /u、/new 或解绑过：不要用这一轮的结果覆盖新选择
        note = tr('bindingChanged');
      } else {
        const newId = res.sessionId || item.id;
        if (newId) {
          const title = item.title && item.title !== '新会话' ? item.title : oneLine(text, 40);
          p.binding = {
            harness: hid,
            id: newId,
            cwd: res.cwd || item.cwd,
            title,
            boundAt: Date.now(),
            ...(item.handoff ? { handoff: item.handoff } : {}),
            ...(item.model ? { model: item.model } : {}),
            ...(item.effort ? { effort: item.effort } : {}),
          };
          // DSH 桌面版按 workspace.json 的 sessionIds 分组，不登记就是「未分组」
          if (hid === 'dsh' && this.cfg.dsh?.registerInWorkspace !== false) {
            const r = registerSession(newId, res.cwd || item.cwd);
            if (r.ok) note = tr('registered', { title: r.title });
            else this.log(`[dsh] 未登记到分组：${r.reason}`);
          }
        }
        p.pending = null;
        saveState();
      }
    }

    if (fork) {
      if (bindingChanged()) {
        note = tr('forkChanged');
      } else {
        const newId = res.sessionId || item.id;
        p.binding = {
          harness: hid,
          id: newId,
          cwd: res.cwd || item.cwd,
          title: oneLine(text, 40),
          boundAt: Date.now(),
          ...(item.model ? { model: item.model } : {}),
          ...(item.effort ? { effort: item.effort } : {}),
        };
        p.forkNext = false;
        saveState();
        note = tr('forkBound', { id: shortId(newId) });
      }
    }

    // 1 对 1 持久兄弟成功收尾：仅成功后推进水位线（失败绝不丢增量），并自动从 index.json 恢复回写能力
    let handoffSync = null;
    const activeId = res.sessionId || item.id;
    if (pendingWatermark && activeId) {
      try {
        updatePairWatermark(activeId, pendingWatermark);
        const deltaNote = tr('delta', { count: syncedDeltaCount });
        note = note ? `${note}\n${deltaNote}` : deltaNote;
      } catch (e) {
        this.log(`[handoff] 推进水位线失败：${e.message || e}`);
      }
    }

    const persistedPair = activeId ? getPairByBranch(activeId) : null;
    const activeHandoff =
      p.binding && p.binding.handoff && String(p.binding.id) === String(activeId)
        ? p.binding.handoff
        : item.handoff ||
          (persistedPair
            ? {
                fromHarness: persistedPair.desktopHarness,
                fromId: persistedPair.desktopId,
                fromTitle: persistedPair.desktopTitle,
                allowWorkspaceRule: persistedPair.allowWorkspaceRule !== false,
              }
            : null);
    if (activeHandoff && activeId) {
      try {
        const targetWs = persistedPair?.workspace || res.cwd || item.cwd;
        const branchItem = {
          harness: hid,
          id: activeId,
          cwd: targetWs,
          title: p.binding?.title || item.title || '',
        };
        const full = readFullTranscript(this.cfg, branchItem, { includeTools: true });
        if (full.schemaMismatch) this.log(`[handoff] 分支转录解析异常：${full.error}`);
        const turns =
          full.ok && full.turns.length
            ? full.turns
            : [
                { role: 'user', text },
                { role: 'assistant', text: out },
              ];
        handoffSync = writeReturnHandoff(this.cfg, {
          workspace: targetWs,
          branchItem,
          sourceItem: activeHandoff,
          turns,
          sourceFile: full.ok ? full.sourceFile || '' : '',
          allowWorkspaceRule: activeHandoff.allowWorkspaceRule !== false,
        });
      } catch (e) {
        this.log(`[handoff] 自动刷新同步规则失败：${e.message || e}`);
      }
    }

    const autoFileAt = Number(this.cfg.autoFileThreshold ?? 3200);
    const sendFile = this.fileSenders.get(peerId);
    if (autoFileAt > 0 && out.length > autoFileAt && sendFile) {
      const file = path.join(OUT_DIR, `${Date.now()}-${hid}.md`);
      let uploaded = false;
      try {
        fs.mkdirSync(OUT_DIR, { recursive: true });
        fs.writeFileSync(file, out, 'utf8');
        p.lastOut = file;
        saveState();
        await sendFile(file, path.basename(file));
        uploaded = true;
      } catch (e) {
        this.log(`[run] 长回复自动转文件失败，降级为文本：${e.message || e}`);
      }
      if (uploaded) {
        await send(
          tr('sentLong', { preview: truncate(out, 600), count: out.length, file: path.basename(file) }),
        );
      } else if (out.length > this.cfg.replyLimit) {
        await send(truncate(out, this.cfg.replyLimit) + tr('fullReply'));
      } else {
        await send(out);
      }
    } else if (out.length > this.cfg.replyLimit) {
      const file = path.join(OUT_DIR, `${Date.now()}-${hid}.txt`);
      try {
        fs.mkdirSync(OUT_DIR, { recursive: true });
        fs.writeFileSync(file, out, 'utf8');
        p.lastOut = file;
        saveState();
      } catch {}
      await send(truncate(out, this.cfg.replyLimit) + tr('fullReply'));
    } else {
      await send(out);
    }
    await send(`— ${label} · ${secs}s`);
    if (note) await send(note);
    return {
      ok: true,
      text: out,
      sessionId: res.sessionId || item.id,
      seconds: secs,
      ...(handoffSync ? { handoffSync } : {}),
      ...(syncedDeltaCount ? { syncedDeltaCount } : {}),
    };
  }

  /** 附件落到会话 cwd 下的 .relay-inbox/<时间戳>/；
   *  按消息分子目录，避免排队中的下一轮删掉上一轮正在读的文件；
   *  超过 inboxTtlMs 的旧目录在保存时顺手清掉。 */
  saveAttachments(cwd, attachments) {
    const root = path.join(cwd, '.relay-inbox');
    fs.mkdirSync(root, { recursive: true });
    const ttl = this.cfg.inboxTtlMs ?? 600000;
    const now = Date.now();
    try {
      for (const d of fs.readdirSync(root)) {
        const abs = path.join(root, d);
        try {
          if (now - fs.statSync(abs).mtimeMs > ttl) fs.rmSync(abs, { recursive: true, force: true });
        } catch {}
      }
    } catch {}
    const stamp = String(now);
    const dir = path.join(root, stamp);
    fs.mkdirSync(dir, { recursive: true });
    const saved = [];
    for (const a of attachments) {
      const raw = String(a.name || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_');
      const safe = raw.slice(-80) || 'file';
      const name = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${safe}`;
      const abs = path.join(dir, name);
      fs.writeFileSync(abs, a.buffer);
      saved.push({ abs, rel: path.join('.relay-inbox', stamp, name), size: a.buffer.length });
    }
    return saved;
  }

  /** 最近动态：只看会话表，不花模型钱 */
  async buildActivity() {
    const lines = [];
    const titles = [];
    for (const hid of harnessIds) {
      if (!this.cfg[hid]?.enabled) continue;
      try {
        const items = await this.listAll(hid);
        const week = items.filter((x) => Date.now() - x.mtime < 7 * 86400000);
        if (!week.length) continue;
        const byWs = new Map();
        for (const x of week) {
          const k = shortPath(x.cwd) || '?';
          byWs.set(k, (byWs.get(k) || 0) + 1);
        }
        const top = [...byWs.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([k, n]) => `${k}（${n} 条）`)
          .join(' · ');
        lines.push(`${hid}：${top}`);
        titles.push(...week.slice(0, 2).map((x) => oneLine(x.title, 18)));
      } catch {}
    }
    if (!lines.length) return '';
    const t = titles.slice(0, 3).join(' / ');
    return `【最近动态】7 天内\n${lines.join('\n')}\n${t ? '最近几条：' + t + '\n' : ''}`;
  }

  /** 跑起来之后先报个到；计时挂在本次运行记录上，互不覆盖，若采集到流式工具操作则一并附带 */
  startProgress(rec, send) {
    const t0 = rec.since;
    rec.first = setTimeout(() => {
      if (!this.running.has(rec.id)) return;
      const tick = () => {
        const s = Math.round((Date.now() - t0) / 1000);
        const base = say('progress', { t: fmtDur(s) });
        const act = rec.activities?.length ? tr('activityLine', { activity: rec.activities.join(' → ') }) : '';
        const review = rec.desktop && !rec.reviewHinted && rec.activities.at(-1) === '等待工具结果';
        if (review) rec.reviewHinted = true;
        send(base + act + (review ? tr('desktopReviewHint') : ''));
      };
      tick();
      rec.interval = setInterval(tick, this.cfg.progressRepeatMs ?? 60000);
    }, this.cfg.progressNoticeMs ?? 20000);
  }

  bindingText(p) {
    if (!p.binding) return tr('notBound');
    const b = p.binding;
    const extras = [];
    if (b.source === 'desktop') extras.push('Antigravity App');
    if (b.model) extras.push(tr('chosenModel', { model: b.model }));
    if (b.effort) extras.push(tr('chosenEffort', { effort: b.effort }));
    const extraStr = extras.length ? `（${extras.join(' · ')}）` : '';
    return tr('binding', { engine: b.harness, cwd: shortPath(b.cwd) || '?', id: shortId(b.id), extraStr, title: oneLine(b.title, 50) });
  }

  async ccBusy(cfg, id) {
    try {
      const list = await harnesses.cc.agents(cfg);
      // 实测：只要是后台会话（不管 busy 还是 idle）都不能直接 resume，
      // CC 一律报 "That session is running in the background"。
      const hit = list.find((a) => a.sessionId === id);
      if (hit) return hit;
    } catch {
      /* 查不到就当不忙，交给 CC 自己报错 */
    }
    return null;
  }

  busyText(item, a) {
    const state = a.state || a.status || '?';
    const what = /working|busy/.test(state) ? tr('foreground') : tr('idleBg');
    return (
      tr('busyLead', { id: shortId(item.id), what }) +
      tr('busyStop') +
      tr('busyFork') +
      tr('busyManual', { agentId: a.id || shortId(item.id) })
    );
  }
}
