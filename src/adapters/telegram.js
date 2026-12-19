// Telegram Bot API 长轮询适配器（免公网 IP，0 第三方依赖，使用 Node 内置 fetch / FormData / Blob）
import path from 'node:path';
import {
  MAX_ATTACHMENT_BYTES,
  isAllowed,
  splitMarkdownChunks,
  readFileAsBlob,
  downloadToBuffer,
} from './common.js';

export function startTelegram({ router, cfg, log }) {
  const token = String(cfg.botToken || '').trim();
  const apiBase = String(cfg.apiBase || 'https://api.telegram.org').replace(/\/+$/, '');
  const allowUsers = Array.isArray(cfg.allowUsers) ? cfg.allowUsers : [];
  const allowGroups = Array.isArray(cfg.allowGroups) ? cfg.allowGroups : [];
  const pollTimeoutSec = Math.max(5, Math.min(50, Number(cfg.pollTimeoutSec) || 30));
  const textChunkMax = Math.max(400, Math.min(4000, Number(cfg.textChunkMax) || 3800));

  if (!token) {
    log('[telegram] 未配置 botToken，跳过启动。');
    return {
      stop() {},
      status() {
        return { enabled: true, connected: false, error: 'missing botToken' };
      },
    };
  }
  if (!allowUsers.length) {
    log('[telegram] ⚠ allowUsers 为空，所有消息会被拒收（私聊 Bot 发一句话可在日志中看到你的 userId）。');
  }

  let stopped = false;
  let connected = false;
  let retry = 0;
  let offset = 0;
  let lastConnectedAt = null;
  let botUsername = '';
  let pollAc = null;
  const warnedUnauth = new Map(); // uid -> lastLogTs

  async function tgCall(method, body, { signal, timeoutMs = 20000 } = {}) {
    const ac = new AbortController();
    const onExtAbort = () => ac.abort();
    if (signal) {
      if (signal.aborted) ac.abort();
      else signal.addEventListener('abort', onExtAbort, { once: true });
    }
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const isForm = body instanceof FormData;
      const res = await fetch(`${apiBase}/bot${token}/${method}`, {
        method: 'POST',
        headers: isForm ? undefined : { 'content-type': 'application/json' },
        body: isForm ? body : JSON.stringify(body || {}),
        signal: ac.signal,
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        throw new Error(json?.description || `HTTP ${res.status}`);
      }
      return json.result;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onExtAbort);
    }
  }

  async function sendTextTo(chatId, text) {
    const chunks = splitMarkdownChunks(String(text ?? ''), textChunkMax);
    for (const part of chunks) {
      if (!part) continue;
      await tgCall('sendMessage', { chat_id: chatId, text: part });
    }
  }

  async function sendImageTo(chatId, absPath) {
    const { blob } = readFileAsBlob(absPath);
    const fd = new FormData();
    fd.append('chat_id', String(chatId));
    fd.append('photo', blob, path.basename(absPath));
    await tgCall('sendPhoto', fd, { timeoutMs: 45000 });
  }

  async function sendFileTo(chatId, absPath, displayName) {
    const { blob } = readFileAsBlob(absPath);
    const fd = new FormData();
    fd.append('chat_id', String(chatId));
    fd.append('document', blob, displayName || path.basename(absPath));
    await tgCall('sendDocument', fd, { timeoutMs: 60000 });
  }

  async function collectAttachments(msg) {
    const attachments = [];
    const skipped = [];
    const items = [];
    if (Array.isArray(msg.photo) && msg.photo.length) {
      const best = msg.photo[msg.photo.length - 1];
      items.push({ fileId: best.file_id, name: `photo_${best.file_unique_id || Date.now()}.jpg`, size: best.file_size || 0 });
    }
    if (msg.document?.file_id) {
      items.push({
        fileId: msg.document.file_id,
        name: msg.document.file_name || `file_${Date.now()}`,
        size: msg.document.file_size || 0,
      });
    }
    for (const it of items) {
      if (it.size && it.size > MAX_ATTACHMENT_BYTES) {
        skipped.push(`${it.name}（超过 25 MB 上限）`);
        continue;
      }
      try {
        const info = await tgCall('getFile', { file_id: it.fileId });
        if (!info?.file_path) throw new Error('无下载路径');
        const dlUrl = `${apiBase}/file/bot${token}/${info.file_path}`;
        const buf = await downloadToBuffer(dlUrl, {}, MAX_ATTACHMENT_BYTES, 25000);
        attachments.push({ name: it.name, buffer: buf });
      } catch (e) {
        skipped.push(`${it.name}（下载失败：${e.message || e}）`);
      }
    }
    return { attachments, skipped };
  }

  async function onMessage(msg) {
    if (!msg || !msg.from || msg.from.is_bot) return;
    const uid = String(msg.from.id);
    const chatId = String(msg.chat?.id || '');
    if (!chatId) return;
    const isGroup = msg.chat?.type === 'group' || msg.chat?.type === 'supergroup';

    if (!isAllowed(uid, allowUsers)) {
      const now = Date.now();
      if (!warnedUnauth.has(uid) || now - warnedUnauth.get(uid) > 60000) {
        warnedUnauth.set(uid, now);
        log(`[telegram] 拒收未授权消息，发送者 userId=${uid}${isGroup ? ` chatId=${chatId}` : ''}（如需放行请填入 config.json 的 telegram.allowUsers）`);
      }
      return;
    }
    if (isGroup && !isAllowed(chatId, allowGroups)) {
      const now = Date.now();
      const k = `g:${chatId}`;
      if (!warnedUnauth.has(k) || now - warnedUnauth.get(k) > 60000) {
        warnedUnauth.set(k, now);
        log(
          `[telegram] 拒收未放行群聊消息，chatId=${chatId}（如需在群聊使用请填入 config.json 的 telegram.allowGroups，或直接私聊 Bot）`,
        );
      }
      return;
    }

    const peerId = isGroup ? `tg:g:${chatId}:${uid}` : `tg:u:${uid}`;
    const send = async (t) => sendTextTo(chatId, t);
    router.imageSenders?.set(peerId, (abs) => sendImageTo(chatId, abs));
    router.fileSenders?.set(peerId, (abs, name) => sendFileTo(chatId, abs, name));

    let text = String(msg.text ?? msg.caption ?? '').trim();
    // 群聊里自动剥离 "/cmd@botname" 里的 @botname 后缀
    if (botUsername && text.startsWith('/')) {
      text = text.replace(new RegExp(`^(\\/[A-Za-z0-9_?]+)@${botUsername}(?=\\s|$)`, 'i'), '$1');
    }

    const { attachments, skipped } = await collectAttachments(msg);
    if (skipped.length && !text && !attachments.length) {
      await send(`⚠ 附件未接收：${skipped.join('；')}`);
      return;
    }
    if (!text && !attachments.length) return;
    if (skipped.length) await send(`⚠ 部分附件未接收：${skipped.join('；')}`);

    log(`[telegram] ${peerId} ← ${router.isDesktopBound?.(peerId) ? '[App]' : text.slice(0, 60)}${attachments.length ? ` [+${attachments.length} 附件]` : ''}`);
    try {
      await router.handle(peerId, text, send, attachments, msg.message_id);
    } catch (e) {
      log('[telegram] 处理异常', e?.stack || String(e));
      try {
        await send(`⚠ 接线员内部错误：${e.message || e}`);
      } catch {}
    }
  }

  async function loop() {
    while (!stopped) {
      try {
        if (!botUsername) {
          const me = await tgCall('getMe', {}, { timeoutMs: 15000 });
          botUsername = String(me?.username || '');
          log(`[telegram] 已就绪 @${botUsername || me?.id}`);
        }
        pollAc = new AbortController();
        const updates = await tgCall(
          'getUpdates',
          {
            offset,
            timeout: pollTimeoutSec,
            allowed_updates: ['message'],
          },
          { signal: pollAc.signal, timeoutMs: (pollTimeoutSec + 15) * 1000 },
        );
        if (!connected) {
          connected = true;
          retry = 0;
          lastConnectedAt = Date.now();
          log('[telegram] 长轮询已连接');
        }
        if (Array.isArray(updates)) {
          for (const u of updates) {
            if (typeof u.update_id === 'number' && u.update_id >= offset) {
              offset = u.update_id + 1;
            }
            if (u.message) {
              // 不阻塞后续 update 拉取，但同 peer 会由 router 自身串行队列保护
              onMessage(u.message).catch((e) => log('[telegram] 消息处理异常', e?.message || e));
            }
          }
        }
      } catch (e) {
        if (stopped) break;
        connected = false;
        const delay = Math.min(30000, 1000 * 2 ** Math.min(retry++, 5));
        log(`[telegram] 轮询断开（${e?.message || e}），${Math.round(delay / 1000)}s 后重试`);
        await new Promise((r) => setTimeout(r, delay));
      } finally {
        pollAc = null;
      }
    }
  }

  loop();

  return {
    stop() {
      stopped = true;
      connected = false;
      try {
        pollAc?.abort();
      } catch {}
    },
    status() {
      return {
        enabled: true,
        connected,
        botUsername,
        retryCount: retry,
        lastConnectedAt,
      };
    },
  };
}
