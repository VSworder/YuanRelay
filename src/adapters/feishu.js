// 飞书 / Lark 官方长连接 WebSocket 适配器（免公网 IP、国内直连、0 第三方依赖）
// 握手：POST /callback/ws/endpoint → 动态 WS URL + pbbp2.Frame 二进制协议
// 收发：im.message.receive_v1 事件（<50ms 立即回 ACK 满足 3s 红线）+ REST 发消息/图片/文件
import path from 'node:path';
import {
  MAX_ATTACHMENT_BYTES,
  isAllowed,
  splitMarkdownChunks,
  readFileAsBlob,
  downloadToBuffer,
} from './common.js';
import { encodeFrame, decodeFrame, getHeader } from './feishu-pb.js';

const FILE_TYPE_MAP = {
  '.opus': 'opus',
  '.mp4': 'mp4',
  '.pdf': 'pdf',
  '.doc': 'doc',
  '.docx': 'doc',
  '.xls': 'xls',
  '.xlsx': 'xls',
  '.ppt': 'ppt',
  '.pptx': 'ppt',
};

function extractPostText(contentObj) {
  const parts = [];
  const locale = contentObj?.zh_cn || contentObj?.en_us || contentObj;
  if (locale?.title) parts.push(String(locale.title));
  if (Array.isArray(locale?.content)) {
    for (const para of locale.content) {
      if (!Array.isArray(para)) continue;
      const line = para
        .map((el) => {
          if (!el) return '';
          if (el.tag === 'text' || el.tag === 'a') return el.text || '';
          if (el.tag === 'code_block') return el.text || '';
          return '';
        })
        .join('');
      if (line.trim()) parts.push(line);
    }
  }
  return parts.join('\n').trim();
}

export function startFeishu({ router, cfg, log }) {
  const appId = String(cfg.appId || '').trim();
  const appSecret = String(cfg.appSecret || '').trim();
  const domain = String(cfg.domain || 'feishu').toLowerCase() === 'lark' ? 'lark' : 'feishu';
  const apiBase = String(
    cfg.apiBase || (domain === 'lark' ? 'https://open.larksuite.com' : 'https://open.feishu.cn'),
  ).replace(/\/+$/, '');
  const allowUsers = Array.isArray(cfg.allowUsers) ? cfg.allowUsers : [];
  const allowGroups = Array.isArray(cfg.allowGroups) ? cfg.allowGroups : [];
  const textChunkMax = Math.max(400, Math.min(4000, Number(cfg.textChunkMax) || 3500));

  if (!appId || !appSecret) {
    log('[feishu] 未配置 appId / appSecret，跳过启动。');
    return {
      stop() {},
      status() {
        return { enabled: true, connected: false, error: 'missing appId/appSecret' };
      },
    };
  }
  if (!allowUsers.length) {
    log('[feishu] ⚠ allowUsers 为空，所有消息会被拒收（私聊机器人发一句话可在日志中看到你的 open_id）。');
  }

  let ws = null;
  let stopped = false;
  let connected = false;
  let retry = 0;
  let lastConnectedAt = null;
  let lastPongAt = null;
  let pingTimer = null;
  let pingIntervalSec = 120;
  let serviceId = 0;
  let tenantToken = '';
  let tenantTokenExp = 0;

  const seenEvents = new Map(); // event_id -> ts (防飞书重推重复执行)
  const chunkCache = new Map(); // message_id -> { sum, parts: Buffer[], ts }
  const warnedUnauth = new Map();

  function stopPing() {
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
  }

  function startPing() {
    stopPing();
    const ms = Math.max(15000, (pingIntervalSec || 120) * 1000);
    pingTimer = setInterval(() => {
      if (!ws || ws.readyState !== 1) return;
      try {
        const buf = encodeFrame({
          seqid: 0n,
          logid: 0n,
          service: serviceId,
          method: 0,
          headers: [{ key: 'type', value: 'ping' }],
        });
        ws.send(buf);
      } catch {}
    }, ms);
    if (pingTimer.unref) pingTimer.unref();
  }

  async function getTenantToken(forceRefresh = false) {
    if (!forceRefresh && tenantToken && Date.now() < tenantTokenExp) return tenantToken;
    const res = await fetch(`${apiBase}/open-apis/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    });
    const j = await res.json().catch(() => null);
    if (!res.ok || !j || j.code !== 0 || !j.tenant_access_token) {
      if (j?.code === 21001) {
        throw new Error(
          '飞书平台策略拦截（code=21001）：个人版或受限租户禁止签发 tenant_access_token，请在飞书新建企业/团队组织并在该组织下创建自建应用（可在飞书 API 调试台先验证）',
        );
      }
      throw new Error(j?.msg || `tenant_access_token HTTP ${res.status}`);
    }
    tenantToken = j.tenant_access_token;
    const expireSec = Math.max(120, Number(j.expire) || 7200);
    tenantTokenExp = Date.now() + (expireSec - 300) * 1000;
    return tenantToken;
  }

  async function fsApi(pathname, { method = 'POST', body, timeoutMs = 20000 } = {}) {
    const callOnce = async (tok) => {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeoutMs);
      try {
        const isForm = body instanceof FormData;
        const headers = { Authorization: `Bearer ${tok}` };
        if (!isForm) headers['content-type'] = 'application/json; charset=utf-8';
        const res = await fetch(`${apiBase}${pathname}`, {
          method,
          headers,
          body: isForm ? body : body !== undefined ? JSON.stringify(body) : undefined,
          signal: ac.signal,
        });
        const j = await res.json().catch(() => null);
        return { res, j };
      } finally {
        clearTimeout(timer);
      }
    };

    let tok = await getTenantToken(false);
    let { res, j } = await callOnce(tok);
    // Token 提前失效时自动刷新重试 1 次
    if (j && (j.code === 99991663 || j.code === 99991668)) {
      tok = await getTenantToken(true);
      ({ res, j } = await callOnce(tok));
    }
    if (!res.ok || !j || (j.code !== undefined && j.code !== 0)) {
      throw new Error(j?.msg || `HTTP ${res.status}`);
    }
    return j.data || j;
  }

  async function sendTextTo(chatId, text) {
    const chunks = splitMarkdownChunks(String(text ?? ''), textChunkMax);
    for (const part of chunks) {
      if (!part) continue;
      await fsApi('/open-apis/im/v1/messages?receive_id_type=chat_id', {
        body: {
          receive_id: chatId,
          msg_type: 'text',
          content: JSON.stringify({ text: part }),
        },
      });
    }
  }

  async function sendImageTo(chatId, absPath) {
    const { blob } = readFileAsBlob(absPath);
    const fd = new FormData();
    fd.append('image_type', 'message');
    fd.append('image', blob, path.basename(absPath));
    const up = await fsApi('/open-apis/im/v1/images', { body: fd, timeoutMs: 45000 });
    const imageKey = up?.image_key;
    if (!imageKey) throw new Error('上传图片未返回 image_key');
    await fsApi('/open-apis/im/v1/messages?receive_id_type=chat_id', {
      body: {
        receive_id: chatId,
        msg_type: 'image',
        content: JSON.stringify({ image_key: imageKey }),
      },
    });
  }

  async function sendFileTo(chatId, absPath, displayName) {
    const name = displayName || path.basename(absPath);
    const ext = path.extname(name).toLowerCase();
    const fileType = FILE_TYPE_MAP[ext] || 'stream';
    const { blob } = readFileAsBlob(absPath);
    const fd = new FormData();
    fd.append('file_type', fileType);
    fd.append('file_name', name);
    fd.append('file', blob, name);
    const up = await fsApi('/open-apis/im/v1/files', { body: fd, timeoutMs: 60000 });
    const fileKey = up?.file_key;
    if (!fileKey) throw new Error('上传文件未返回 file_key');
    await fsApi('/open-apis/im/v1/messages?receive_id_type=chat_id', {
      body: {
        receive_id: chatId,
        msg_type: 'file',
        content: JSON.stringify({ file_key: fileKey }),
      },
    });
  }

  function sweepSeen() {
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (const [k, ts] of seenEvents) {
      if (ts < cutoff) seenEvents.delete(k);
    }
    for (const [k, v] of chunkCache) {
      if (v.ts < cutoff) chunkCache.delete(k);
    }
  }

  async function handleEventJson(rawJson) {
    let ev;
    try {
      ev = JSON.parse(rawJson);
    } catch {
      return;
    }
    const eventType = ev?.header?.event_type || ev?.event?.type || '';
    const eventId = ev?.header?.event_id || '';
    if (eventType !== 'im.message.receive_v1') return;

    sweepSeen();
    if (eventId) {
      if (seenEvents.has(eventId)) return;
      seenEvents.set(eventId, Date.now());
    }

    const sender = ev.event?.sender;
    if (!sender || sender.sender_type === 'app') return;
    const uid = String(sender.sender_id?.open_id || sender.sender_id?.user_id || '');
    const msg = ev.event?.message;
    if (!uid || !msg) return;

    const chatId = String(msg.chat_id || '');
    if (!chatId) return;
    const isGroup = msg.chat_type === 'group';

    if (!isAllowed(uid, allowUsers)) {
      const now = Date.now();
      if (!warnedUnauth.has(uid) || now - warnedUnauth.get(uid) > 60000) {
        warnedUnauth.set(uid, now);
        log(
          `[feishu] 拒收未授权消息，发送者 open_id=${uid}${isGroup ? ` chat_id=${chatId}` : ''}（如需放行请填入 config.json 的 feishu.allowUsers）`,
        );
      }
      return;
    }
    if (isGroup && !isAllowed(chatId, allowGroups)) {
      const now = Date.now();
      const k = `g:${chatId}`;
      if (!warnedUnauth.has(k) || now - warnedUnauth.get(k) > 60000) {
        warnedUnauth.set(k, now);
        log(
          `[feishu] 拒收未放行群聊消息，chat_id=${chatId}（如需在群聊使用请填入 config.json 的 feishu.allowGroups，或直接一对一私聊机器人）`,
        );
      }
      return;
    }

    const peerId = isGroup ? `fs:g:${chatId}:${uid}` : `fs:u:${uid}`;
    const send = async (t) => sendTextTo(chatId, t);
    router.imageSenders?.set(peerId, (abs) => sendImageTo(chatId, abs));
    router.fileSenders?.set(peerId, (abs, name) => sendFileTo(chatId, abs, name));

    let contentObj = {};
    try {
      contentObj = JSON.parse(msg.content || '{}');
    } catch {}

    let text = '';
    const attachments = [];
    const skipped = [];
    const mtype = String(msg.message_type || '');

    if (mtype === 'text') {
      text = String(contentObj.text || '').replace(/@_user_\d+\s*/g, '').trim();
    } else if (mtype === 'post') {
      text = extractPostText(contentObj).replace(/@_user_\d+\s*/g, '').trim();
    } else if (mtype === 'image' && contentObj.image_key) {
      try {
        const tok = await getTenantToken();
        const url = `${apiBase}/open-apis/im/v1/messages/${msg.message_id}/resources/${contentObj.image_key}?type=image`;
        const buf = await downloadToBuffer(url, { Authorization: `Bearer ${tok}` }, MAX_ATTACHMENT_BYTES, 25000);
        attachments.push({ name: `${contentObj.image_key}.png`, buffer: buf });
      } catch (e) {
        skipped.push(`图片（下载失败：${e.message || e}）`);
      }
    } else if (mtype === 'file' && contentObj.file_key) {
      const fname = contentObj.file_name || `${contentObj.file_key}.bin`;
      try {
        const tok = await getTenantToken();
        const url = `${apiBase}/open-apis/im/v1/messages/${msg.message_id}/resources/${contentObj.file_key}?type=file`;
        const buf = await downloadToBuffer(url, { Authorization: `Bearer ${tok}` }, MAX_ATTACHMENT_BYTES, 25000);
        attachments.push({ name: fname, buffer: buf });
      } catch (e) {
        skipped.push(`${fname}（下载失败：${e.message || e}）`);
      }
    } else {
      return;
    }

    if (skipped.length && !text && !attachments.length) {
      await send(`⚠ 附件未接收：${skipped.join('；')}`);
      return;
    }
    if (!text && !attachments.length) return;
    if (skipped.length) await send(`⚠ 部分附件未接收：${skipped.join('；')}`);

    log(`[feishu] ${peerId} ← ${router.isDesktopBound?.(peerId) ? '[App]' : text.slice(0, 60)}${attachments.length ? ` [+${attachments.length} 附件]` : ''}`);
    try {
      await router.handle(peerId, text, send, attachments, msg.message_id);
    } catch (e) {
      log('[feishu] 处理异常', e?.stack || String(e));
      try {
        await send(`⚠ 接线员内部错误：${e.message || e}`);
      } catch {}
    }
  }

  function onBinaryFrame(rawData) {
    let frame;
    try {
      frame = decodeFrame(rawData);
    } catch (e) {
      log('[feishu] 帧解码失败', e?.message || e);
      return;
    }
    const type = getHeader(frame, 'type');

    if (frame.method === 0) {
      // Control frame (pong)
      if (type === 'pong') {
        lastPongAt = Date.now();
        if (frame.payload?.length) {
          try {
            const c = JSON.parse(frame.payload.toString('utf8'));
            if (c?.PingInterval && Number(c.PingInterval) !== pingIntervalSec) {
              pingIntervalSec = Number(c.PingInterval);
              startPing();
            }
          } catch {}
        }
      }
      return;
    }

    if (frame.method === 1) {
      // Data frame: 先组片，再 50ms 内立即回写 ACK，最后异步交由 router 处理
      const t0 = Date.now();
      const msgId = getHeader(frame, 'message_id');
      const sum = Math.max(1, parseInt(getHeader(frame, 'sum') || '1', 10) || 1);
      const seq = Math.max(0, parseInt(getHeader(frame, 'seq') || '0', 10) || 0);

      let payloadBuf = frame.payload;
      if (sum > 1 && msgId) {
        let entry = chunkCache.get(msgId);
        if (!entry) {
          entry = { sum, parts: new Array(sum), received: 0, ts: Date.now() };
          chunkCache.set(msgId, entry);
        }
        if (!entry.parts[seq]) {
          entry.parts[seq] = frame.payload;
          entry.received++;
        }
        if (entry.received < sum) return;
        payloadBuf = Buffer.concat(entry.parts);
        chunkCache.delete(msgId);
      }

      // 立即发送 ACK 帧（飞书要求 3s 内响应，否则重复推送）
      try {
        const ackHeaders = [...(frame.headers || []), { key: 'biz_rt', value: String(Date.now() - t0) }];
        const ackBuf = encodeFrame({
          seqid: frame.seqid,
          logid: frame.logid,
          service: frame.service,
          method: 1,
          headers: ackHeaders,
          payload: Buffer.from(JSON.stringify({ code: 200 }), 'utf8'),
        });
        if (ws && ws.readyState === 1) ws.send(ackBuf);
      } catch (e) {
        log('[feishu] 发送 ACK 失败', e?.message || e);
      }

      if (type === 'event' && payloadBuf?.length) {
        handleEventJson(payloadBuf.toString('utf8')).catch((e) => log('[feishu] 事件处理异常', e?.message || e));
      }
    }
  }

  function scheduleRetry() {
    if (stopped) return;
    const delay = Math.min(30000, 1000 * 2 ** Math.min(retry++, 5));
    setTimeout(connect, delay);
  }

  async function connect() {
    if (stopped) return;
    try {
      const res = await fetch(`${apiBase}/callback/ws/endpoint`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', locale: 'zh' },
        body: JSON.stringify({ AppID: appId, AppSecret: appSecret }),
      });
      const j = await res.json().catch(() => null);
      if (!res.ok || !j || j.code !== 0 || !j.data?.URL) {
        throw new Error(j?.msg || `endpoint HTTP ${res.status}`);
      }
      const wsUrl = String(j.data.URL);
      const cc = j.data.ClientConfig || {};
      if (cc.PingInterval) pingIntervalSec = Number(cc.PingInterval);
      try {
        const u = new URL(wsUrl);
        serviceId = parseInt(u.searchParams.get('service_id') || '0', 10) || 0;
      } catch {}

      log(`[feishu] 连接长连接网关 …`);
      ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';
      ws.addEventListener('open', () => {
        connected = true;
        retry = 0;
        lastConnectedAt = Date.now();
        startPing();
        log('[feishu] 长连接已建立');
      });
      ws.addEventListener('message', (ev) => {
        if (ev.data instanceof ArrayBuffer) {
          onBinaryFrame(Buffer.from(ev.data));
        } else if (Buffer.isBuffer(ev.data)) {
          onBinaryFrame(ev.data);
        } else if (typeof ev.data === 'string') {
          onBinaryFrame(Buffer.from(ev.data, 'utf8'));
        }
      });
      ws.addEventListener('error', () => {
        /* close 里统一处理 */
      });
      ws.addEventListener('close', () => {
        stopPing();
        connected = false;
        log('[feishu] 长连接断开');
        scheduleRetry();
      });
    } catch (e) {
      connected = false;
      log(`[feishu] 握手失败（${e?.message || e}），准备重试`);
      scheduleRetry();
    }
  }

  connect();

  return {
    stop() {
      stopped = true;
      connected = false;
      stopPing();
      try {
        ws?.close();
      } catch {}
    },
    status() {
      return {
        enabled: true,
        connected,
        domain,
        retryCount: retry,
        lastConnectedAt,
        lastPongAt,
      };
    },
  };
}
