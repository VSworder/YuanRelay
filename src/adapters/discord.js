// Discord Gateway v10 WebSocket 适配器（免公网 IP，0 第三方依赖，使用 Node 内置 WebSocket / fetch / FormData）
import path from 'node:path';
import {
  MAX_ATTACHMENT_BYTES,
  isAllowed,
  splitMarkdownChunks,
  readFileAsBlob,
  downloadToBuffer,
} from './common.js';

// GUILD_MESSAGES (1<<9) | DIRECT_MESSAGES (1<<12) | MESSAGE_CONTENT (1<<15) = 37376
const INTENTS = (1 << 9) | (1 << 12) | (1 << 15);

export function startDiscord({ router, cfg, log }) {
  const token = String(cfg.botToken || '').trim();
  const defaultGateway = String(cfg.gatewayUrl || 'wss://gateway.discord.gg/?v=10&encoding=json').trim();
  const apiBase = String(cfg.apiBase || 'https://discord.com/api/v10').replace(/\/+$/, '');
  const allowUsers = Array.isArray(cfg.allowUsers) ? cfg.allowUsers : [];
  const allowChannels = Array.isArray(cfg.allowChannels) ? cfg.allowChannels : [];
  const textChunkMax = Math.max(400, Math.min(1950, Number(cfg.textChunkMax) || 1850));

  if (!token) {
    log('[discord] 未配置 botToken，跳过启动。');
    return {
      stop() {},
      status() {
        return { enabled: true, connected: false, error: 'missing botToken' };
      },
    };
  }
  if (!allowUsers.length) {
    log('[discord] ⚠ allowUsers 为空，所有消息会被拒收（私聊 Bot 发一句话可在日志中看到你的 userId）。');
  }

  let ws = null;
  let stopped = false;
  let connected = false;
  let retry = 0;
  let lastConnectedAt = null;
  let lastPongAt = null;
  let hbTimer = null;
  let hbAcked = true;
  let lastSeq = null;
  let sessionId = '';
  let resumeUrl = '';
  let botUserId = '';
  let botTag = '';
  const warnedUnauth = new Map();

  function stopHeartbeat() {
    if (hbTimer) {
      clearInterval(hbTimer);
      hbTimer = null;
    }
  }

  function wsSend(payload) {
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify(payload));
    }
  }

  function startHeartbeat(intervalMs) {
    stopHeartbeat();
    hbAcked = true;
    const ms = Math.max(5000, Number(intervalMs) || 41250);
    hbTimer = setInterval(() => {
      if (!ws || ws.readyState !== 1) return;
      if (!hbAcked) {
        log('[discord] 心跳 ACK 超时，判定假死，主动断开重连');
        try {
          ws.close(4000, 'heartbeat timeout');
        } catch {}
        return;
      }
      hbAcked = false;
      wsSend({ op: 1, d: lastSeq });
    }, ms);
    if (hbTimer.unref) hbTimer.unref();
  }

  async function dcRest(pathname, { method = 'POST', body, timeoutMs = 20000 } = {}) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const isForm = body instanceof FormData;
      const headers = { Authorization: `Bot ${token}` };
      if (!isForm) headers['content-type'] = 'application/json';
      const res = await fetch(`${apiBase}${pathname}`, {
        method,
        headers,
        body: isForm ? body : body !== undefined ? JSON.stringify(body) : undefined,
        signal: ac.signal,
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status} ${errText.slice(0, 160)}`);
      }
      return res.status === 204 ? {} : await res.json().catch(() => ({}));
    } finally {
      clearTimeout(timer);
    }
  }

  async function sendTextTo(channelId, text) {
    const chunks = splitMarkdownChunks(String(text ?? ''), textChunkMax);
    for (const part of chunks) {
      if (!part) continue;
      await dcRest(`/channels/${channelId}/messages`, { body: { content: part } });
    }
  }

  async function sendAssetTo(channelId, absPath, displayName) {
    const { blob } = readFileAsBlob(absPath);
    const fd = new FormData();
    fd.append('payload_json', JSON.stringify({ content: '' }));
    fd.append('files[0]', blob, displayName || path.basename(absPath));
    await dcRest(`/channels/${channelId}/messages`, { body: fd, timeoutMs: 60000 });
  }

  async function onMessageCreate(d) {
    if (!d || !d.author || d.author.bot) return;
    const uid = String(d.author.id || '');
    if (!uid || (botUserId && uid === botUserId)) return;
    const channelId = String(d.channel_id || '');
    if (!channelId) return;
    const isGuild = Boolean(d.guild_id);

    if (!isAllowed(uid, allowUsers)) {
      const now = Date.now();
      if (!warnedUnauth.has(uid) || now - warnedUnauth.get(uid) > 60000) {
        warnedUnauth.set(uid, now);
        log(
          `[discord] 拒收未授权消息，发送者 userId=${uid}${isGuild ? ` channelId=${channelId}` : ''}（如需放行请填入 config.json 的 discord.allowUsers）`,
        );
      }
      return;
    }
    if (isGuild && !isAllowed(channelId, allowChannels)) {
      const now = Date.now();
      const k = `ch:${channelId}`;
      if (!warnedUnauth.has(k) || now - warnedUnauth.get(k) > 60000) {
        warnedUnauth.set(k, now);
        log(
          `[discord] 拒收未放行服务器频道消息，channelId=${channelId}（如需在频道使用请填入 config.json 的 discord.allowChannels，或直接私聊 DM Bot）`,
        );
      }
      return;
    }

    const peerId = isGuild ? `dc:c:${channelId}:${uid}` : `dc:u:${uid}`;
    const send = async (t) => sendTextTo(channelId, t);
    router.imageSenders?.set(peerId, (abs) => sendAssetTo(channelId, abs));
    router.fileSenders?.set(peerId, (abs, name) => sendAssetTo(channelId, abs, name));

    let text = String(d.content || '').trim();
    if (botUserId) {
      text = text.replace(new RegExp(`<@!?${botUserId}>`, 'g'), '').trim();
    }

    const attachments = [];
    const skipped = [];
    if (Array.isArray(d.attachments)) {
      for (const a of d.attachments) {
        const name = a.filename || `attachment_${Date.now()}`;
        if (a.size && a.size > MAX_ATTACHMENT_BYTES) {
          skipped.push(`${name}（超过 25 MB 上限）`);
          continue;
        }
        if (!a.url) continue;
        try {
          const buf = await downloadToBuffer(a.url, {}, MAX_ATTACHMENT_BYTES, 25000);
          attachments.push({ name, buffer: buf });
        } catch (e) {
          skipped.push(`${name}（下载失败：${e.message || e}）`);
        }
      }
    }

    if (skipped.length && !text && !attachments.length) {
      await send(`⚠ 附件未接收：${skipped.join('；')}`);
      return;
    }
    if (!text && !attachments.length) return;
    if (skipped.length) await send(`⚠ 部分附件未接收：${skipped.join('；')}`);

    log(`[discord] ${peerId} ← ${router.isDesktopBound?.(peerId) ? '[App]' : text.slice(0, 60)}${attachments.length ? ` [+${attachments.length} 附件]` : ''}`);
    try {
      await router.handle(peerId, text, send, attachments, d.id);
    } catch (e) {
      log('[discord] 处理异常', e?.stack || String(e));
      try {
        await send(`⚠ 接线员内部错误：${e.message || e}`);
      } catch {}
    }
  }

  function handlePayload(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof msg.s === 'number') lastSeq = msg.s;

    if (msg.op === 10) {
      // Hello
      startHeartbeat(msg.d?.heartbeat_interval);
      if (sessionId && lastSeq !== null) {
        wsSend({ op: 6, d: { token, session_id: sessionId, seq: lastSeq } });
      } else {
        wsSend({
          op: 2,
          d: {
            token,
            intents: INTENTS,
            properties: { os: process.platform, browser: 'YuanRelay', device: 'YuanRelay' },
          },
        });
      }
    } else if (msg.op === 1) {
      // Server requested immediate heartbeat
      wsSend({ op: 1, d: lastSeq });
    } else if (msg.op === 11) {
      // Heartbeat ACK
      hbAcked = true;
      lastPongAt = Date.now();
    } else if (msg.op === 7) {
      // Reconnect requested
      log('[discord] 网关请求重连 (OP 7)');
      try {
        ws?.close(4001, 'reconnect');
      } catch {}
    } else if (msg.op === 9) {
      // Invalid Session
      const resumable = Boolean(msg.d);
      if (!resumable) {
        sessionId = '';
        resumeUrl = '';
        lastSeq = null;
      }
      log(`[discord] 会话失效 (OP 9, resumable=${resumable})，准备重新鉴权`);
      try {
        ws?.close(4002, 'invalid session');
      } catch {}
    } else if (msg.op === 0) {
      // Dispatch
      if (msg.t === 'READY') {
        connected = true;
        retry = 0;
        lastConnectedAt = Date.now();
        sessionId = String(msg.d?.session_id || '');
        if (msg.d?.resume_gateway_url) {
          resumeUrl = String(msg.d.resume_gateway_url).replace(/\/+$/, '') + '/?v=10&encoding=json';
        }
        botUserId = String(msg.d?.user?.id || '');
        botTag = msg.d?.user?.username || botUserId;
        log(`[discord] 已连接 (${botTag})`);
      } else if (msg.t === 'RESUMED') {
        connected = true;
        retry = 0;
        lastConnectedAt = Date.now();
        log('[discord] 会话已 Resume 恢复');
      } else if (msg.t === 'MESSAGE_CREATE') {
        onMessageCreate(msg.d).catch((e) => log('[discord] 消息处理异常', e?.message || e));
      }
    }
  }

  function scheduleRetry() {
    if (stopped) return;
    const delay = Math.min(30000, 1000 * 2 ** Math.min(retry++, 5));
    setTimeout(connect, delay);
  }

  function connect() {
    if (stopped) return;
    const targetUrl = sessionId && resumeUrl ? resumeUrl : defaultGateway;
    log(`[discord] 连接网关 ${targetUrl} …`);
    try {
      ws = new WebSocket(targetUrl);
    } catch (e) {
      log('[discord] 构造 WebSocket 失败', e.message);
      return scheduleRetry();
    }
    ws.addEventListener('message', (ev) => {
      const raw = typeof ev.data === 'string' ? ev.data : ev.data?.toString?.() ?? '';
      handlePayload(raw);
    });
    ws.addEventListener('error', () => {
      /* close 里统一处理 */
    });
    ws.addEventListener('close', (ev) => {
      stopHeartbeat();
      connected = false;
      // 不可恢复鉴权/Intent 错（4004 Token 无效, 4014 未开 MESSAGE_CONTENT intent）给出明确中文提示
      if (ev.code === 4004) {
        log('[discord] ❌ 认证失败（4004）：botToken 无效，请检查 config.json 的 discord.botToken。');
        stopped = true;
        return;
      }
      if (ev.code === 4014) {
        log('[discord] ❌ 权限拒绝（4014）：请在 Discord Developer Portal → Bot 中开启 MESSAGE CONTENT INTENT 后重启。');
        stopped = true;
        return;
      }
      log(`[discord] 连接断开（code=${ev.code || 0}）`);
      scheduleRetry();
    });
  }

  connect();

  return {
    stop() {
      stopped = true;
      connected = false;
      stopHeartbeat();
      try {
        ws?.close(1000, 'shutdown');
      } catch {}
    },
    status() {
      return {
        enabled: true,
        connected,
        botTag,
        retryCount: retry,
        lastConnectedAt,
        lastPongAt,
      };
    },
  };
}
