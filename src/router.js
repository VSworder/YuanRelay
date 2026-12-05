// 接线员核心：指令解析、会话枚举、绑定、加锁执行。
// 这一层不调任何模型——只做路由。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { OUT_DIR, patchDispatchConfig } from './config.js';
import { peer, saveState } from './state.js';
import { enqueue } from './queue.js';
import { truncate, fmtTime, shortPath, shortId, oneLine, stripAnsi } from './util.js';
import { harnesses, harnessIds, aliases } from './harnesses/index.js';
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
import { say, fmtDur } from './voice.js';
import { readBalance } from './balance.js';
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
  's', 'status', 'stop', 'last', 'clean', 'id', 'balance', 'reset',
  ...Object.keys(aliases),
]);
const ALL_CAP = 30;
const PAGE = 10;

function buildHelp(dispatchEnabled) {
  const lines = [
    dispatchEnabled ? '【接线员指令】' : '【接线员指令 · 纯指令模式】',
    '— 会话与路由 —',
    '/h                 看各引擎会话数',
    `/h ${harnessIds.join('|')}  看会话列表（支持 /h oc、/h cc all）`,
    '/u 3 / /u / /u 0   绑定第 3 条 / 看当前绑定 / 解绑',
    '/new [引擎] [工作区] 新开会话（工作区可用短名或完整路径）',
    '/cc 3 你好          不绑定，直接对第 3 条说话',
    '直接发文字           发给当前绑定的会话',
    '',
    '— 引擎与接力 —',
    '/engine [cc|agy|on|off]  查看或热切前台引擎 / 纯指令模式',
    '/model [模型|default]    查看或切换当前绑定会话的模型',
    '/effort [low|medium|high|default]  切换当前会话推理强度（cc/codex）',
    '/handoff [clear|unlink]  查看/导出交接、清理规则或解绑兄弟（/交接）',
    '/fork / /stopbg    CC 后台冲突时建副本继续 / 停掉后台进程',
  ];
  if (dispatchEnabled) {
    lines.push('/home              回前台总台（绑定时说「回前台」也可；兼容 /yxj）');
  }
  lines.push(
    '',
    '— 状态与工具 —',
    '/s                 状态（绑定 / 运行进度 / 本机健康）',
    '/stop              停掉正在跑的一轮',
    '/last / /last file  重发上一轮输出 / 以文件发送全文',
    '/clean / /id       清空附件暂存区 / 看完整会话 id 与 cwd',
    '/余额              查 DeepSeek 余额',
  );
  if (dispatchEnabled) {
    lines.push('/本子 / /换页       查看全部记忆 / 前台换一页（本子不丢）');
  }
  return lines.join('\n');
}

function fmtSize(n) {
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

export class Router {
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
      : `新会话（${p.pending?.harness}）`;
    this.bumpEpoch(p);
    p.binding = null;
    p.pending = null;
    p.forkNext = false;
    saveState();
    const send = this.senders.get(peerId);
    if (send) {
      const span = ms >= 60000 ? `${Math.round(ms / 60000)} 分钟` : `${Math.round(ms / 1000)} 秒`;
      try {
        await send(say('autoUnbind', { span, was }));
      } catch {}
    }
  }

  // ---------- 跨会话转述：先发确认卡片，用户确认后才执行 ----------
  requestTransfer(peerId, { card, execute, send, meta = {} }) {
    if (this.transfers.has(peerId)) {
      return { ok: false, error: '还有一条转述在等确认，先回复「确认转述」或「取消」' };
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
      Promise.resolve(send('（转述确认超时，已取消）')).catch(() => {});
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
      return { ok: false, error: '还有一份文件在等发送确认，先回复「确认发送」或「取消」' };
    }
    const ms = this.cfg.transferConfirmMs ?? 120000;
    const timer = setTimeout(() => {
      if (!this.pendingSends.has(peerId)) return;
      this.pendingSends.delete(peerId);
      Promise.resolve(send('（文件发送确认超时，已取消）')).catch(() => {});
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

  async handle(peerId, raw, send, attachments = []) {
    this.senders.set(peerId, send);
    this.touch(peerId);
    const p0 = peer(peerId);
    p0.lastGapMs = p0.lastActive ? Date.now() - p0.lastActive : null;
    p0.lastActive = Date.now();
    const text = String(raw ?? '').trim();
    // 节奏信号：最近一分钟来了几条、多长；只给事实，不下"他在忙"的判断
    const nowMs = Date.now();
    p0.recent = (p0.recent || []).filter((x) => nowMs - x.t < 120000);
    p0.recent.push({ t: nowMs, len: text.length });
    if (p0.recent.length > 12) p0.recent = p0.recent.slice(-12);
    if (!text && !attachments.length) return send('（空消息）');

    // 有待确认的跨会话转述：确认/取消由 relay 直接处理，这条消息不进模型。
    // 回其他内容则取消转述，并照常把这条消息往下处理。
    const pendingTransfer = this.transfers.get(peerId);
    if (pendingTransfer) {
      const low = text.toLowerCase();
      if (text === '确认转述' || text === '确认' || low === 'confirm' || low === 'yes') {
        this.clearTransfer(peerId);
        this.markTransfer(peerId, { status: 'running', startedAt: Date.now() });
        await send('已确认，正在执行…');
        Promise.resolve()
          .then(() => pendingTransfer.execute())
          .then((res) => {
            const ok = !res || res.ok !== false;
            this.markTransfer(peerId, {
              status: ok ? 'done' : 'failed',
              finishedAt: Date.now(),
              preview: ok ? String((res && res.text) || '').replace(/\s+/g, ' ').slice(0, 400) : '',
              error: ok ? '' : String((res && res.error) || '未知错误').slice(0, 300),
              sessionId: (res && res.sessionId) || null,
              notified: false,
            });
            if (!ok) {
              Promise.resolve(send(`转述失败：${(res && res.error) || '未知错误'}`)).catch(() => {});
            }
          })
          .catch((e) => {
            this.markTransfer(peerId, {
              status: 'failed',
              finishedAt: Date.now(),
              error: String(e.message || e).slice(0, 300),
              notified: false,
            });
            Promise.resolve(send(`转述失败：${e.message || e}`)).catch(() => {});
          });
        return;
      }
      this.clearTransfer(peerId);
      this.markTransfer(peerId, { status: 'cancelled', finishedAt: Date.now() });
      if (text === '取消' || text === '不转' || low === 'cancel' || low === 'no') return send('已取消操作。');
      await send('已取消待确认转述，继续处理当前消息。');
    }

    // 有待确认的工作区文件发送：确认/取消由 relay 直接处理，不进模型。
    const pendingSend = this.pendingSends.get(peerId);
    if (pendingSend) {
      const low = text.toLowerCase();
      if (text === '确认发送' || text === '确认' || low === 'confirm' || low === 'yes') {
        this.clearFileSend(peerId);
        try {
          await pendingSend.execute();
          return send(`已发送：${pendingSend.meta?.name || '文件'}`);
        } catch (e) {
          return send(`⚠ 文件发送失败：${e.message || e}`);
        }
      }
      this.clearFileSend(peerId);
      if (text === '取消' || text === '不发' || low === 'cancel' || low === 'no') return send('已取消发送文件。');
      await send('已取消文件发送，继续处理当前消息。');
    }

    // 绑定状态下的逃生词：仅在开启前台「渊星笺」时生效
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
      return send('我在这儿。');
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
    if (!m) return this.toBound(peerId, text, send, attachments);

    const name = m[1].toLowerCase();
    // 不认识的斜杠指令：绑定时原样转发给目标会话（/model、/compact 之类归它管）
    if (!KNOWN_COMMANDS.has(name)) {
      if (p0.binding) return this.toBound(peerId, text, send, attachments);
      return send(`不认识指令 /${name}。发 /help 看指令表。`);
    }
    if (attachments.length) return send('附件只支持发给会话正文：先 /u 绑定，再直接发文件。');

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
    if (name === 'reset') return this.cmdResetDispatch(send);
    if (name === 'id') return this.cmdId(peerId, send);

    const hid = aliases[name];
    if (hid) return rest ? this.cmdDirect(peerId, hid, rest, send) : this.cmdList(peerId, hid, send);

    return send(`不认识指令 /${name}。发送 /help 看指令表。`);
  }

  // ---------- /h ----------
  async cmdList(peerId, rest, send) {
    if (!rest) {
      const lines = ['接线员 · harness 一览'];
      for (const hid of Object.keys(harnesses)) {
        if (!this.cfg[hid]?.enabled) {
          lines.push(`${hid}  ${harnesses[hid].label}（未启用）`);
          continue;
        }
        let n = '!';
        try {
          n = (await this.listAll(hid)).length;
        } catch {}
        lines.push(`${hid}  ${harnesses[hid].label}  ${n} 个会话`);
      }
      lines.push('', `看列表：${harnessIds.map((id) => `/h ${id}`).join('  ')}`);
      return send(lines.join('\n'));
    }

    const parts = rest.split(/\s+/);
    const hid = aliases[parts[0].toLowerCase()];
    if (!hid) return send(`不认识 ${parts[0]}。可选：${harnessIds.join(' / ')}`);
    if (!this.cfg[hid]?.enabled) return send(`${hid} 未启用。`);

    // 列表晚于命令返回时，不要用旧结果覆盖用户后来发起的 /h
    const p = peer(peerId);
    const seq = (p.listSeq || 0) + 1;
    p.listSeq = seq;
    p.lastList = null;
    const all = await this.listAll(hid);
    if (!all.length) return send(`${hid}：没有可续接的会话。`);

    const scope = (parts[1] || '').toLowerCase();
    let page;
    let head;
    if (scope === 'all') {
      page = all.slice(0, ALL_CAP);
      head = `${hid} · 全部 ${page.length} / 共 ${all.length}`;
    } else if (/^\d+$/.test(scope)) {
      const p = Math.max(1, parseInt(scope, 10));
      page = all.slice((p - 1) * PAGE, p * PAGE);
      head = `${hid} · 第 ${p} 页（共 ${all.length}）`;
    } else {
      page = all.slice(0, PAGE);
      head = `${hid} · 最近 ${page.length} / 共 ${all.length}`;
    }
    if (!page.length) return send(`${hid}：这一页是空的。`);
    if ((p.listSeq || 0) !== seq) {
      // 晚到的旧页不要展示：用户看到的页和 lastList 必须一致
      return send('列表已更新，这次结果作废，请重发 /h。');
    }
    p.lastList = {
      harness: hid,
      items: page.map((x) => ({
        harness: x.harness,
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
        ? '  [桌面版·只读]'
        : x.source === 'desktop-code'
          ? '  [桌面Code]'
          : x.preset && (this.cfg.dsh?.transport || 'acp') === 'headless'
            ? '  [桌面版·不能续]'
            : '';
      return `${i + 1}. ${t}  ${proj}  「${oneLine(x.title, 40)}」${mark}`;
    });
    lines.unshift(head + (scope === 'all' ? '' : `（/h ${hid} all 看全部）`));
    lines.push('', '绑定：/u 序号');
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
      return send('已解绑。');
    }

    const n = parseInt(rest, 10);
    if (!p.lastList?.items?.length) return send('先 /h <harness> 看列表，再 /u 序号。');
    if (!Number.isFinite(n) || n < 1 || n > p.lastList.items.length) {
      return send(`序号超出范围（1–${p.lastList.items.length}）。`);
    }
    const item = p.lastList.items[n - 1];
    if (item.readOnly) {
      return send(
        `⚠ 这条是 Antigravity 桌面版只读记录（${shortId(item.id)}），为避免损坏桌面端私有状态不支持直接绑定写入。\n` +
          `推荐：直接对前台总台说「把这条桌面版会话接力开一条新 agy 或 cc 会话」，系统会无损打包上下文新开分支，干完活自动同步回工作区。`,
      );
    }
    this.bumpEpoch(p);
    p.binding = {
      harness: item.harness,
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
    return send(
      `已绑定 ${item.harness} · ${shortPath(item.cwd) || '?'} · ${shortId(item.id)}\n「${oneLine(item.title, 50)}」\n直接发文字即可。`,
    );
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
    if (!this.cfg[hid]?.enabled) return send(`${hid} 未启用。`);

    let cwd = (hid === p.binding?.harness ? p.binding?.cwd : null) || this.cfg[hid].defaultCwd;
    let note = '';
    if (pathArg) {
      const r = resolveWorkspace(pathArg);
      if (!r.ok) {
        const choices = r.choices.length ? `\n可用工作区：${r.choices.join(' / ')}` : '';
        return send(`找不到工作区「${pathArg}」。${choices}\n也可以写完整路径。`);
      }
      cwd = r.path;
      if (r.title && r.title !== shortPath(r.path)) note = ` · ${r.title}`;
      if (!r.registered && hid === 'dsh') note += '（不在 DSH 工作区清单里，会显示为未分组）';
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
      if (!okRoot) return send(`路径不在允许的工作区根里。可用根：${roots.join(' / ')}`);
    }

    this.bumpEpoch(p);
    p.pending = { harness: hid, cwd };
    p.binding = null;
    saveState();
    return send(`已切到新会话（${hid} · ${shortPath(cwd) || cwd}${note}）。下一条消息作为开场。`);
  }

  // ---------- /fork ----------
  async cmdFork(peerId, send) {
    const p = peer(peerId);
    if (!p.binding) return send('先绑定一个会话，再 /fork。');
    if (p.binding.harness !== 'cc') return send(`只有 cc 支持 fork；${p.binding.harness} 没有副本模式。`);
    this.bumpEpoch(p);
    p.forkNext = true;
    saveState();
    return send(
      `已切到分支模式：下一条消息在副本里继续，原会话 ${shortId(p.binding.id)} 不动。\n发完会自动绑到副本上。`,
    );
  }

  // ---------- /stopbg ----------
  async cmdStopBg(peerId, send) {
    const p = peer(peerId);
    if (!p.binding) return send('先绑定会话。');
    if (p.binding.harness !== 'cc') return send('只有 cc 有后台会话这个概念。');
    const id = p.binding.id;
    const hit = await this.ccBusy(this.cfg.cc, id);
    if (!hit) return send(`${shortId(id)} 不在后台列表里，直接发消息就行。`);

    const child = spawn(this.cfg.cc.command, [...(this.cfg.cc.commandArgs || []), 'stop', hit.id || shortId(id)], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const { stdout, stderr, code } = await collect(child);
    const msg = (stdout || stderr).trim().split('\n').slice(0, 3).join('\n');
    if (code !== 0) return send(`⚠ 停止失败（退出码 ${code}）\n${truncate(msg, 300)}`);
    return send(`已停止后台会话 ${shortId(id)}。\n现在直接发消息，resume 的就是它本身，不会产生副本。`);
  }

  // ---------- /engine ----------
  async cmdEngine(peerId, rest, send) {
    this.cfg.dispatch = this.cfg.dispatch || {};
    const d = this.cfg.dispatch;
    const arg = String(rest || '').trim();
    if (!arg) {
      const m = buildSelfMeta(this.cfg);
      const modeText = d.enabled ? `开启（前台=${m.harness} · 模型=${m.model} · 档位=${m.effort}）` : '已关闭（纯 / 指令模式）';
      const lines = [
        `前台模式：${modeText}`,
        `生图能力：${m.imageGen ? '支持（agy 内置）' : '不支持（切 /engine agy 可用）'}`,
        `风格层：${m.hasPersona ? '自定义 data/persona.md' : '默认中性章程'}`,
        `已启用引擎：${m.enabledHarnesses.join(' / ') || '无'}`,
        '用法：/engine cc   /engine agy [模型]   /engine off   /engine on',
      ];
      return send(lines.join('\n'));
    }

    const parts = arg.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    if (cmd === 'off' || cmd === 'disable' || cmd === '关') {
      d.enabled = false;
      patchDispatchConfig({ enabled: false });
      return send('已热切换为纯 `/` 指令模式（关闭前台总台）。随时发 /engine on 可恢复。');
    }
    if (cmd === 'on' || cmd === 'enable' || cmd === '开') {
      d.enabled = true;
      patchDispatchConfig({ enabled: true });
      const m = buildSelfMeta(this.cfg);
      return send(`已开启前台总台（当前：${m.harness} · ${m.model}）。`);
    }

    const target = cmd === 'claude' ? 'cc' : cmd === 'antigravity' ? 'agy' : cmd;
    if (target !== 'cc' && target !== 'agy') {
      return send('前台仅支持 cc 或 agy（也可用 /engine on 或 /engine off）。');
    }
    if (!this.cfg[target]?.enabled) {
      return send(`⚠ 引擎 ${target} 尚未启用，请先在启动器或 config.json 中启用 ${target}。`);
    }
    if (target === 'agy' && isGroupPeer(peerId)) {
      return send('⚠ agy 前台仅限本人私聊使用，不支持群聊切换。');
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
      `已热切前台为 ${m.harness}（模型：${m.model} · ${m.imageGen ? '支持生图' : '文字引擎'}）。无需重启，本子与各引擎会话历史均已保留。`,
    );
  }

  // ---------- /model（当前绑定会话临时覆盖模型，不改全局配置） ----------
  async cmdModel(peerId, rest, send) {
    const p = peer(peerId);
    const slot = p.binding || p.pending;
    if (!slot) {
      return send('当前未绑定会话。请先 /u 绑定会话（或 /new 准备新会话）；切换前台模型请用 /engine。');
    }
    const hid = slot.harness;
    if (hid === 'dsh') {
      return send('dsh 会话模型由其本地配置/会话预设决定，暂不支持按会话热切模型。');
    }
    const arg = String(rest || '').trim();
    if (!arg) {
      const cur = slot.model || `默认（${this.cfg[hid]?.model || '沿用引擎全局配置'}）`;
      const lines = [`当前会话模型（${hid}）：${cur}`];
      if (hid === 'cc') {
        const { defaultModel, models } = discoverCcModels(this.cfg.cc);
        if (models.length) {
          lines.push(`本机 CC 配置可选模型：${models.join(' / ')}${defaultModel ? `（默认：${defaultModel}）` : ''}`);
        }
      }
      lines.push('用法：/model <模型名>   或   /model default（恢复默认）');
      return send(lines.join('\n'));
    }
    const low = arg.toLowerCase();
    if (low === 'default' || low === 'reset' || low === 'clear' || arg === '默认' || arg === '重置') {
      delete slot.model;
      saveState();
      return send(`已恢复当前 ${hid} 会话模型为默认配置。`);
    }
    slot.model = arg;
    saveState();
    return send(`已为当前 ${hid} 会话切换模型：${slot.model}（仅影响本会话，不改全局配置；/model default 可恢复）。`);
  }

  // ---------- /effort（当前绑定会话临时覆盖推理强度，支持 cc / codex） ----------
  async cmdEffort(peerId, rest, send) {
    const p = peer(peerId);
    const slot = p.binding || p.pending;
    if (!slot) {
      return send('当前未绑定会话。请先 /u 绑定会话（或 /new 准备新会话）。');
    }
    const hid = slot.harness;
    if (hid !== 'cc' && hid !== 'codex') {
      return send(`${hid} 暂不支持按会话切换推理强度（当前支持 cc / codex）。`);
    }
    const arg = String(rest || '').trim();
    if (!arg) {
      return send(
        `当前会话推理强度（${hid}）：${slot.effort || '默认'}\n用法：/effort low | medium | high | default`,
      );
    }
    const map = { low: 'low', 低: 'low', medium: 'medium', 中: 'medium', high: 'high', 高: 'high' };
    const low = arg.toLowerCase();
    if (low === 'default' || low === 'reset' || low === 'clear' || arg === '默认' || arg === '重置') {
      delete slot.effort;
      saveState();
      return send(`已恢复当前 ${hid} 会话推理强度为默认。`);
    }
    const val = map[low] || map[arg];
    if (!val) {
      return send('可选强度：low（低）/ medium（中）/ high（高）/ default（默认）。');
    }
    slot.effort = val;
    saveState();
    return send(`已为当前 ${hid} 会话设置推理强度：${val}（仅影响本会话，不改全局配置；/effort default 可恢复）。`);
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
        if (!r.ok) return send(`找不到工作区「${wsArg}」，请绑定会话后发 /handoff clear 或传入有效工作区名。`);
        ws = r.path;
        const roots = Array.isArray(this.cfg.dispatch?.allowedRoots) ? this.cfg.dispatch.allowedRoots.filter(Boolean) : [];
        if (roots.length) {
          const norm = (x) => path.resolve(String(x)).toLowerCase().replace(/[\\/]+$/, '');
          const target = norm(ws);
          if (!roots.some((root) => target === norm(root) || target.startsWith(norm(root) + path.sep))) {
            return send(`工作区不在允许的白名单根目录内，拒绝清理。`);
          }
        }
      }
      if (!ws) return send('当前没有绑定会话，也未指定工作区。用法：/handoff clear [工作区名]');
      const res = clearWorkspaceHandoff(ws);
      if (!res.ok) return send(`⚠ 清理失败：${res.error}`);
      if (!res.existed) return send(`工作区 ${shortPath(ws) || ws} 下目前没有远程交接规则文件。`);
      return send(`已移除工作区同步规则：${res.path}\n（备份镜像仍保留在 data/handoffs/，按需查看）`);
    }

    if (sub === 'unlink' || sub === '解绑兄弟' || sub === '解除配对' || sub === '解绑') {
      const targetId = parts[1] || p.binding?.id || '';
      if (!targetId) {
        return send('当前没有绑定会话，也未指定会话 ID。用法：/handoff unlink [会话ID]');
      }
      const res = removePair(targetId);
      if (!res.ok) {
        return send(`未找到与 ${shortId(targetId)} 关联的持久兄弟配对。`);
      }
      if (p.binding && (String(p.binding.id) === String(res.removed.branchId) || String(p.binding.id) === String(res.removed.desktopId))) {
        delete p.binding.handoff;
        saveState();
      }
      return send(
        `已解除持久兄弟配对（桌面 ${shortId(res.removed.desktopId)} ↔ 分支 ${res.removed.branchHarness} ${shortId(res.removed.branchId)}）。\n（不会删除任何会话，仅停止双向自动同步）`,
      );
    }

    if (p.binding) {
      const b = p.binding;
      const pair = getPairByBranch(b.id);
      const full = readFullTranscript(this.cfg, b, { includeTools: true });
      if (!full.ok) {
        if (full.schemaMismatch) this.log(`[handoff] ${full.error}`);
        return send(`⚠ 暂时读不到当前会话转录：${full.error}`);
      }
      if (!full.turns.length) {
        return send('当前会话还没有可导出的对话轮次。');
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
        `已导出交接记录（${b.harness} · ${shortPath(syncWs) || '?'} · ${shortId(b.id)}，共 ${sync.turnCount} 条，${fmtSize(sync.bytes)}）`,
      ];
      if (pair) {
        lines.push(
          `· 持久兄弟配对：桌面 ${shortId(pair.desktopId)} ↔ 本分支（已同步桌面水位线：${pair.desktopSyncedTurns || 0} 条，/handoff unlink 可解除）`,
        );
      }
      if (sync.workspaceRulePath) {
        lines.push(`· 工作区自动感知规则：${sync.workspaceRulePath}`);
        if (sync.gitExcluded) lines.push('· Git 隔离：已写入 .git/info/exclude（git status 零脏改动）');
        lines.push('· 回到桌面版原会话直接继续聊即可自动感知；消化完后发 /handoff clear 可移除');
      } else {
        lines.push('· 未写入工作区规则（当前工作区不在 allowedRoots 白名单或为前台目录）');
      }
      lines.push(`· 镜像备份：${sync.mirrorPath}`);
      return send(lines.join('\n'));
    }

    const list = listHandoffs();
    if (!list.length) {
      return send('目前没有已生成的交接记录。\n先绑定会话后发 /handoff 导出，或通过分支接力自动生成。');
    }
    const lines = ['最近的远程交接记录（data/handoffs）'];
    for (let i = 0; i < Math.min(8, list.length); i++) {
      const it = list[i];
      lines.push(`${i + 1}. ${fmtTime(it.mtime)}  ${it.name}（${fmtSize(it.size)}）`);
      lines.push(`   ${it.path}`);
    }
    lines.push('', '清理工作区同步规则：/handoff clear [工作区名]');
    return send(lines.join('\n'));
  }

  // ---------- /s ----------
  async cmdStatus(peerId, send) {
    const p = peer(peerId);
    const lines = [this.bindingText(p)];
    const runs = this.runsFor(peerId);
    if (runs.length) {
      const head = runs[0];
      const secs = Math.round((Date.now() - head.since) / 1000);
      const act = head.activities?.length ? ` · 最近：${head.activities.join(' → ')}` : '';
      lines.push(`正在跑：${head.label}（${secs}s${act}）${runs.length > 1 ? `，另有 ${runs.length - 1} 条排队` : ''}`);
    } else {
      lines.push('状态：空闲');
    }
    const h = await systemHealth().catch(() => null);
    if (h) {
      const parts = [];
      if (h.cpu) parts.push(`CPU ${h.cpu}`);
      if (h.mem) parts.push(`内存 ${h.mem}`);
      if (h.power) parts.push(`电源 ${h.power}`);
      if (parts.length) lines.push(`本机：${parts.join(' · ')}`);
      if (h.disks?.length) lines.push(`磁盘：${h.disks.join(' / ')}`);
      if (h.topProcs?.length) lines.push(`占用前三：${h.topProcs.join('、')}`);
    }
    return send(lines.join('\n'));
  }

  // ---------- /stop ----------
  async cmdStop(peerId, send) {
    const runs = this.runsFor(peerId);
    if (!runs.length) return send('没有在跑的任务。');
    for (const r of runs) {
      r.stopped = true;
      r.ac.abort();
    }
    const label = runs[runs.length - 1].label;
    return send(`⏹ 已中止：${label}${runs.length > 1 ? `（含排队 ${runs.length - 1} 条）` : ''}`);
  }

  // ---------- /last ----------
  async cmdLast(peerId, rest, send) {
    const p = peer(peerId);
    if (!p.lastOut || !fs.existsSync(p.lastOut)) return send('没有上一轮输出。');
    const mode = String(rest || '').trim().toLowerCase();
    if (mode === 'file' || mode === '文件') {
      const sendFile = this.fileSenders.get(peerId);
      if (!sendFile) return send('当前通道暂不支持发送文件，请直接用 /last 查看文本。');
      const name = path.basename(p.lastOut);
      try {
        await sendFile(p.lastOut, name);
        return send(`已将上一轮全文以文件发送（${name}）。`);
      } catch (e) {
        return send(`⚠ 发送文件失败：${e.message || e}`);
      }
    }
    const t = fs.readFileSync(p.lastOut, 'utf8');
    const cap = Math.max(this.cfg.replyLimit * 2, 3000);
    return send(truncate(t, cap));
  }

  // ---------- /换页 ----------
  async cmdResetDispatch(send) {
    if (!this.cfg.dispatch?.enabled) {
      return send('当前为纯指令模式（已关闭前台总台），可在启动器中重新开启。');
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
    const lines = ['本子', ''];
    lines.push(`关于你（只读，手动编辑 data/profile.md）：${profile.length ? profile.join('；') : '（空）'}`);
    lines.push(`偏好：${m.prefs.length ? m.prefs.join('；') : '（空）'}`);
    lines.push(`在做：${m.doing.length ? m.doing.join('；') : '（空）'}`);
    if (open.length) {
      lines.push('待办：');
      for (const t of open) {
        const due = t.dueAt ? ` · ${new Date(t.dueAt).toLocaleString('zh-CN', { hour12: false })}` : '';
        lines.push(`  [${t.id}] ${t.text}${due}`);
      }
    } else {
      lines.push('待办：（空）');
    }
    if (done.length) lines.push(`已完成：${done.length} 条`);
    return send(lines.join('\n'));
  }

  // ---------- /余额 ----------
  async cmdBalance(send) {
    const b = await readBalance(this.cfg);
    if (!b.ok) return send(`查不到余额：${b.error}`);
    return send(`余额 ${b.total} ${b.currency}（赠送 ${b.granted} / 充值 ${b.topped}）`);
  }

  // ---------- /clean ----------
  async cmdClean(peerId, send) {
    const p = peer(peerId);
    const cwd = p.pending?.cwd || p.binding?.cwd;
    if (!cwd) return send('没有绑定会话，不知道清哪儿。');
    const dir = path.join(cwd, '.relay-inbox');
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return send(`已清空 ${shortPath(cwd) || cwd} 下的 .relay-inbox。`);
    } catch (e) {
      return send(`清理失败：${e.message}`);
    }
  }

  // ---------- /id ----------
  async cmdId(peerId, send) {
    const p = peer(peerId);
    if (p.pending) return send(`待新建：${p.pending.harness} · ${p.pending.cwd}`);
    if (!p.binding) return send('没有绑定。');
    const b = p.binding;
    return send(`${b.harness}\nid: ${b.id}\ncwd: ${b.cwd || '?'}`);
  }

  // ---------- /<harness> <n> <text> ----------
  async cmdDirect(peerId, hid, rest, send) {
    const m = rest.match(/^(\d+)\s+([\s\S]+)$/);
    if (!m) {
      const p = peer(peerId);
      if (p.binding?.harness === hid && rest) return this.toBound(peerId, rest, send);
      return send(`用法：/${hid} <序号> <要说的话>，或先 /h ${hid} 看列表。`);
    }
    const n = parseInt(m[1], 10);
    const text = m[2].trim();
    const p = peer(peerId);
    if (!p.lastList || p.lastList.harness !== hid) return send(`先 /h ${hid} 看列表。`);
    const item = p.lastList.items[n - 1];
    if (!item) return send(`序号超出范围（1–${p.lastList.items.length}）。`);
    if (item.readOnly) {
      return send(
        `⚠ 这条是 Antigravity 桌面版只读记录（${shortId(item.id)}），不支持直接发消息写入。\n` +
          `请对前台总台发起分支接力（新开 agy / cc 会话带入上下文）。`,
      );
    }
    return this.runOn(peerId, { ...item, harness: hid }, text, send, false);
  }

  // ---------- 发往当前绑定 ----------
  async toBound(peerId, text, send, attachments = []) {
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
            await send('新会话还在开，开好后会自动接着发。');
          } catch {}
        }
      }
      return send('新会话还没开出来，这条没发出去。');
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
      return send('还没绑定会话。先 /h 看列表、/u 序号绑定；或 /new 新开一个。');
    }
    const b = p.binding;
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
      return send('当前为纯指令模式（已关闭前台总台），用 /u 0 可解绑当前会话；如需启用前台请在启动器打开开关。');
    }
    const p = peer(peerId);
    if (!p.binding && !p.pending) return send('本来就在前台。');
    const was = p.binding;
    this.bumpEpoch(p);
    p.binding = null;
    p.pending = null;
    p.forkNext = false;
    saveState();
    return send(
      was ? `回来了。刚才是 ${was.harness} · ${shortPath(was.cwd) || '?'} · ${shortId(was.id)}。` : '回来了。',
    );
  }

  // ---------- 前台会话（渊星笺） ----------
  async runDispatcher(peerId, text, send, attachments = []) {
    const d = this.cfg.dispatch;
    if (!d?.enabled) return send('还没绑定会话。先 /h 看列表、/u 序号绑定；或 /new 新开一个。');

    // 附件落在前台自己的工作区，她自己 Read
    let prompt = text;
    if (attachments.length) {
      let inbox = [];
      try {
        inbox = this.saveAttachments(d.cwd, attachments);
      } catch (e) {
        return send(`附件没存下来：${e.message}`);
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
    if (!h) return send(`⚠ 未知前台引擎：${hid}`);
    if (!this.cfg[hid]?.enabled) {
      return send(`⚠ 前台引擎 ${hid} 未启用（请在启动器或 config.json 启用 ${hid}，或把前台切回 cc）。`);
    }
    // 合规保护：agy 订阅仅限本人私聊使用，禁止群聊共享
    if (hid === 'agy' && isGroupPeer(peerId)) {
      return send('⚠ agy 前台仅限本人私聊使用，不支持群聊。');
    }

    const label = hid === 'agy' ? 'YuanRelay 前台 (agy)' : 'YuanRelay 前台';

    const activity = await this.buildActivity();
    const cfg = dispatcherCfg(this.cfg, peerId, activity);
    const finalPrompt = cfg._dynamicContext ? cfg._dynamicContext + prompt : prompt;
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
      return send(`⚠ 前台出错：${e.message || e}`);
    }
    clearTimeout(timer);
    this.finish(rec);
    if (ac.signal.aborted) return send(say('aborted'));

    const out = stripAnsi(res.text || '').trim();
    if (!out) {
      const tail = (res.stderr || '').split('\n').slice(-6).join('\n');
      return send(`⚠ 前台没有输出${res.code ? `（退出码 ${res.code}）` : ''}\n${truncate(tail, 400)}`);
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
    const label = `${hid} · ${shortPath(item.cwd) || '?'} · ${fresh ? '新会话' : shortId(item.id)}`;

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
          `⚠ 这个 dsh 会话接不了：${chk.reason}\n` +
          `· /new ${shortPath(item.cwd) || ''} 开个新会话干活\n` +
          `· 或者改用 cc`;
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
        const msg = `⚠ 附件保存失败：${e.message}`;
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
      const msg = `⚠ 出错：${e.message || e}`;
      await send(msg);
      return { ok: false, error: msg };
    }
    clearTimeout(timer);
    this.finish(rec);

    if (ac.signal.aborted) {
      if (!rec.stopped) await send(`${say('aborted')}（超时）`);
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
        ? '\n（这条旧 CC 会话含 DeepSeek 接口不兼容的 tool_definition 历史块，无法续接；请换一条或用 /new 开新会话）'
        : '';
      const msg = `${say('failed', { code: res.code || 'API' })}\n${truncate(rawDetail, 600) || '（没有输出）'}${hint}`;
      await send(msg);
      const shortErr = isToolDef422
        ? '旧 CC 会话含不兼容的 tool_definition 历史块，无法续接（请换一条或开新会话）'
        : truncate(rawDetail, 260) || `退出码 ${res.code}`;
      return { ok: false, error: shortErr };
    }
    if (!out) out = '（没有输出）';
    // 任意会话跑完（含新建/分支接力/续接）立刻清掉该引擎的 30s 列表缓存，确保新会话和最新 mtime 立即可见
    this.cache.delete(hid);

    const p = peer(peerId);
    let note = '';
    const bindingChanged = () => (p.epoch || 0) !== epoch0;
    if (fresh) {
      if (bindingChanged()) {
        // 期间用户 /u、/new 或解绑过：不要用这一轮的结果覆盖新选择
        note = '（期间绑定已变，本次结果未写回）';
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
            if (r.ok) note = `已登记到分组：${r.title}`;
            else this.log(`[dsh] 未登记到分组：${r.reason}`);
          }
        }
        p.pending = null;
        saveState();
      }
    }

    if (fork) {
      if (bindingChanged()) {
        note = '（期间绑定已变，副本未写回）';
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
        note = `已切到副本：${shortId(newId)}`;
      }
    }

    // 1 对 1 持久兄弟成功收尾：仅成功后推进水位线（失败绝不丢增量），并自动从 index.json 恢复回写能力
    let handoffSync = null;
    const activeId = res.sessionId || item.id;
    if (pendingWatermark && activeId) {
      try {
        updatePairWatermark(activeId, pendingWatermark);
        const deltaNote = `已自动同步桌面端新增 ${syncedDeltaCount} 条进展`;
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
          `${truncate(out, 600)}\n\n（完整回复共 ${out.length} 字，已自动发为 ${path.basename(file)}；也可发 /last 查看全文）`,
        );
      } else if (out.length > this.cfg.replyLimit) {
        await send(truncate(out, this.cfg.replyLimit) + '\n全文：/last（或 /last file 以文件发送）');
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
      await send(truncate(out, this.cfg.replyLimit) + '\n全文：/last（或 /last file 以文件发送）');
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
        const act = rec.activities?.length ? `\n· 最近：${rec.activities.join(' → ')}` : '';
        send(base + act);
      };
      tick();
      rec.interval = setInterval(tick, this.cfg.progressRepeatMs ?? 60000);
    }, this.cfg.progressNoticeMs ?? 20000);
  }

  bindingText(p) {
    if (!p.binding) return '当前没有绑定。先 /h 看列表。';
    const b = p.binding;
    const extras = [];
    if (b.model) extras.push(`模型=${b.model}`);
    if (b.effort) extras.push(`强度=${b.effort}`);
    const extraStr = extras.length ? `（${extras.join(' · ')}）` : '';
    return `绑定：${b.harness} · ${shortPath(b.cwd) || '?'} · ${shortId(b.id)}${extraStr}\n「${oneLine(b.title, 50)}」`;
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
    const what = /working|busy/.test(state) ? '正在电脑上跑' : '还挂在电脑后台（已空闲）';
    return (
      `⚠ ${shortId(item.id)} ${what}，CC 不允许 resume 后台会话。\n` +
      `推荐：/stopbg   停掉后台会话，然后直接发消息（一条线，不产生副本，会话不会丢）\n` +
      `备选：/fork     用副本接着聊，原会话不动（之后两条线各写各的）\n` +
      `也可以自己在电脑上执行：claude stop ${a.id || shortId(item.id)}`
    );
  }
}
