// OneBot v11 正向 WebSocket 适配器（NapCat / SnowLuma 都能连）。
// 用 Node 自带的全局 WebSocket，不引第三方依赖。
export function startOneBot({ router, cfg, log }) {
  const { url, accessToken, allowUsers = [], allowGroups = [] } = cfg;
  const fullUrl = accessToken
    ? `${url}${url.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(accessToken)}`
    : url;

  if (!allowUsers.length && !allowGroups.length) {
    log('[onebot] ⚠ allowUsers / allowGroups 都是空的，所有消息会被拒绝。请先在 config.json 里填白名单。');
  }

  let ws = null;
  let retry = 0;
  let closedByUs = false;
  let lastConnectedAt = null;
  let lastActivityAt = 0;
  let lastPongAt = null;
  let hbFails = 0;
  let hbTimer = null;
  let seq = 0;
  const pendingActions = new Map(); // echo -> {resolve, reject}
  const heartbeatMs = Number(cfg.heartbeatMs ?? 45000);
  const textChunkMax = Math.max(400, Number(cfg.textChunkMax) || 1600);

  function stopHeartbeat() {
    if (hbTimer) {
      clearInterval(hbTimer);
      hbTimer = null;
    }
  }

  function startHeartbeat() {
    stopHeartbeat();
    if (!heartbeatMs || heartbeatMs < 10000) return;
    hbFails = 0;
    hbTimer = setInterval(async () => {
      if (closedByUs || !ws || ws.readyState !== 1) return;
      if (Date.now() - lastActivityAt < heartbeatMs * 0.8) return;
      try {
        await callAction('get_status', {}, 10000);
        hbFails = 0;
        lastPongAt = Date.now();
      } catch (e) {
        hbFails++;
        log(`[onebot] 探活失败（${hbFails}/2）：${e.message || e}`);
        if (hbFails >= 2 && ws && ws.readyState === 1) {
          log('[onebot] 判定连接假死，主动断开重连');
          try {
            ws.close();
          } catch {}
        }
      }
    }, heartbeatMs);
    if (hbTimer.unref) hbTimer.unref();
  }

  /** 超长纯文本按段落/换行智能拆段，降低 QQ 长气泡风控吞消息风险 */
  function splitForQQ(raw, maxLen = textChunkMax) {
    const s = String(raw ?? '');
    if (s.length <= maxLen) return [s];
    const chunks = [];
    let rest = s;
    while (rest.length > maxLen) {
      let cut = rest.lastIndexOf('\n\n', maxLen);
      if (cut < maxLen * 0.4) cut = rest.lastIndexOf('\n', maxLen);
      if (cut < maxLen * 0.3) cut = maxLen;
      chunks.push(rest.slice(0, cut).trimEnd());
      rest = rest.slice(cut).replace(/^\n+/, '');
    }
    if (rest) chunks.push(rest);
    return chunks.length ? chunks : [''];
  }

  function allowed(kind, id, list) {
    return list.includes('*') || list.map(String).includes(String(id));
  }

  function callAction(action, params, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (!ws || ws.readyState !== 1) return reject(new Error('ws 未连接'));
      const echo = `a${++seq}`;
      const timer = setTimeout(() => {
        pendingActions.delete(echo);
        reject(new Error(`${action} 超时`));
      }, timeoutMs);
      pendingActions.set(echo, {
        resolve: (d) => {
          clearTimeout(timer);
          resolve(d);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      ws.send(JSON.stringify({ action, params, echo }));
    });
  }

  function extractText(message) {
    if (typeof message === 'string') return message;
    if (Array.isArray(message)) {
      return message
        .filter((s) => s && s.type === 'text')
        .map((s) => s.data?.text ?? '')
        .join('')
        .trim();
    }
    return '';
  }

  async function sendTo(event, text) {
    if (!ws || ws.readyState !== 1) return false;
    let delivered = true;
    const chunks = splitForQQ(text);
    for (let i = 0; i < chunks.length; i++) {
      const part = chunks[i];
      try {
        if (event.message_type === 'group') {
          const msg =
            i === 0
              ? [
                  { type: 'at', data: { qq: String(event.user_id) } },
                  { type: 'text', data: { text: ' ' + part } },
                ]
              : [{ type: 'text', data: { text: part } }];
          await callAction('send_group_msg', { group_id: event.group_id, message: msg }, 15000);
        } else {
          // 消息段数组：文本按字面处理，模型输出里的 [CQ:...] 不会被 NapCat 解析
          await callAction(
            'send_private_msg',
            { user_id: event.user_id, message: [{ type: 'text', data: { text: part } }] },
            15000,
          );
        }
        if (i + 1 < chunks.length) await new Promise((r) => setTimeout(r, 200));
      } catch (e) {
        delivered = false;
        log(`[onebot] 发送文本失败（段 ${i + 1}/${chunks.length}）：${e.message || e}`);
      }
    }
    return delivered;
  }

  /** 发本地图片（等待 NapCat 返回确认，失败抛错供上层感知） */
  async function sendImageTo(event, absPath) {
    const file = 'file:///' + String(absPath).replace(/\\/g, '/');
    if (event.message_type === 'group' || event.group_id) {
      return await callAction(
        'send_group_msg',
        {
          group_id: event.group_id,
          message: [
            { type: 'at', data: { qq: String(event.user_id) } },
            { type: 'image', data: { file } },
          ],
        },
        30000,
      );
    }
    return await callAction(
      'send_private_msg',
      { user_id: event.user_id, message: [{ type: 'image', data: { file } }] },
      30000,
    );
  }

  /** 发本地文件（走 OneBot v11 / NapCat 的 upload_private_file / upload_group_file，等待回执） */
  async function sendFileTo(event, absPath, displayName) {
    const pathMod = await import('node:path');
    const name = String(displayName || pathMod.basename(absPath) || 'file');
    if (event.message_type === 'group' || event.group_id) {
      return await callAction(
        'upload_group_file',
        { group_id: event.group_id, file: absPath, name },
        60000,
      );
    }
    return await callAction(
      'upload_private_file',
      { user_id: event.user_id, file: absPath, name },
      60000,
    );
  }

  const MAX_INBOUND_FILE_BYTES = Math.max(1024 * 1024, Number(cfg.maxInboundFileBytes) || 25 * 1024 * 1024);

  /** OneBot 返回的 file 字段可能是 base64://、http(s):// 或本地路径；强制单文件大小上限防 OOM */
  async function toBuffer(value, maxBytes = MAX_INBOUND_FILE_BYTES) {
    if (!value) return null;
    const s = String(value);
    if (s.startsWith('base64://')) {
      const b64 = s.slice('base64://'.length);
      const est = Math.floor((b64.length * 3) / 4);
      if (est > maxBytes) throw new Error(`文件超过上限（>${Math.round(maxBytes / 1048576)} MB）`);
      return Buffer.from(b64, 'base64');
    }
    if (/^https?:\/\//i.test(s)) {
      const r = await fetch(s);
      if (!r.ok) throw new Error(`下载失败 HTTP ${r.status}`);
      const cl = Number(r.headers.get('content-length') || 0);
      if (cl > maxBytes) throw new Error(`文件超过上限（>${Math.round(maxBytes / 1048576)} MB）`);
      const ab = await r.arrayBuffer();
      if (ab.byteLength > maxBytes) throw new Error(`文件超过上限（>${Math.round(maxBytes / 1048576)} MB）`);
      return Buffer.from(ab);
    }
    const fs = await import('node:fs');
    if (fs.existsSync(s)) {
      const st = fs.statSync(s);
      if (st.size > maxBytes) throw new Error(`文件超过上限（>${Math.round(maxBytes / 1048576)} MB）`);
      return fs.readFileSync(s);
    }
    return null;
  }

  /** 收图片/文件段，尽量下载成 Buffer；失败记录错误供提示，不阻塞文字 */
  async function collectAttachments(data, log) {
    const segs = Array.isArray(data.message) ? data.message : [];
    const out = [];
    const skipped = [];
    for (const seg of segs) {
      if (!seg || (seg.type !== 'image' && seg.type !== 'file')) continue;
      const d = seg.data || {};
      log(`[onebot] 附件段 ${seg.type}: ${JSON.stringify(seg).slice(0, 400)}`);
      const name = d.file_name || d.name || d.file || `${seg.type}-${Date.now()}`;
      let buf = null;
      try {
        if (d.url) {
          buf = await toBuffer(d.url);
        } else if (seg.type === 'image') {
          const r = await callAction('get_image', { file: d.file });
          buf = await toBuffer(r?.file || r?.base64);
        } else {
          const params = d.file_id ? { file_id: d.file_id } : { file: d.file };
          if (data.message_type === 'group') params.group_id = data.group_id;
          const r = await callAction('get_file', params);
          buf = await toBuffer(r?.file || r?.url || r?.base64);
        }
      } catch (e) {
        log(`[onebot] 附件下载失败（${seg.type}）：${e.message}`);
        skipped.push(`${name}：${e.message}`);
      }
      if (buf && buf.length) out.push({ name, buffer: buf });
    }
    return { attachments: out, skipped };
  }

  /** 补齐 NapCat / OneBot v11 的 notice 类文件推送（offline_file / group_upload） */
  async function collectNoticeFile(data, log) {
    const f = data.file || {};
    const name = f.name || f.file_name || `file-${Date.now()}`;
    const size = Number(f.size || 0);
    if (size > MAX_INBOUND_FILE_BYTES) {
      return {
        attachments: [],
        skipped: [`${name}：文件超过上限（>${Math.round(MAX_INBOUND_FILE_BYTES / 1048576)} MB）`],
      };
    }
    let buf = null;
    try {
      if (f.url) {
        buf = await toBuffer(f.url);
      } else if (f.id || f.file_id || f.busid) {
        const params = f.id ? { file_id: f.id } : { file_id: f.file_id };
        if (data.group_id) params.group_id = data.group_id;
        const r = await callAction('get_file', params);
        buf = await toBuffer(r?.file || r?.url || r?.base64);
      }
    } catch (e) {
      log(`[onebot] notice 文件下载失败（${name}）：${e.message}`);
      return { attachments: [], skipped: [`${name}：${e.message}`] };
    }
    return buf && buf.length ? { attachments: [{ name, buffer: buf }], skipped: [] } : { attachments: [], skipped: [] };
  }

  async function onEvent(raw) {
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    // 动作响应
    if (data.echo && pendingActions.has(data.echo)) {
      const p = pendingActions.get(data.echo);
      pendingActions.delete(data.echo);
      if (data.status === 'ok' || data.retcode === 0) p.resolve(data.data || {});
      else p.reject(new Error(data.message || data.wording || `retcode=${data.retcode}`));
      return;
    }

    const isFileNotice =
      data.post_type === 'notice' && (data.notice_type === 'offline_file' || data.notice_type === 'group_upload');
    if (data.post_type !== 'message' && !isFileNotice) return;

    const uid = String(data.user_id || '');
    if (!uid) return;
    const isGroup = data.message_type === 'group' || (isFileNotice && data.notice_type === 'group_upload');
    const gid = isGroup && data.group_id ? String(data.group_id) : null;

    // 不论私聊还是群聊，发送者都必须在用户白名单里
    if (!allowed('user', uid, allowUsers)) return;
    if (gid && !allowed('group', gid, allowGroups)) return;

    const peerId = gid ? `qq:g:${gid}:${uid}` : `qq:u:${uid}`;
    const targetEvent = {
      message_type: isGroup ? 'group' : 'private',
      user_id: data.user_id,
      group_id: data.group_id,
    };
    const send = async (t) => sendTo(targetEvent, t);
    router.imageSenders?.set(peerId, (abs) => sendImageTo(targetEvent, abs));
    router.fileSenders?.set(peerId, (abs, name) => sendFileTo(targetEvent, abs, name));

    let attachments = [];
    let skipped = [];
    let text = '';
    if (isFileNotice) {
      const res = await collectNoticeFile(data, log);
      attachments = res.attachments;
      skipped = res.skipped;
      if (!attachments.length && skipped.length) {
        await send(`⚠ 附件未接收：${skipped.join('；')}`);
        return;
      }
      if (!attachments.length) return;
    } else {
      const res = await collectAttachments(data, log);
      attachments = res.attachments;
      skipped = res.skipped;
      text = extractText(data.message);
      if (!text) {
        const rawText = String(data.raw_message || '').trim();
        // 有附件时别把 CQ 码当正文喂给模型
        text = attachments.length ? rawText.replace(/\[CQ:[^\]]*\]/g, '').trim() : rawText;
      }
      if (skipped.length && !text && !attachments.length) {
        await send(`⚠ 附件未接收：${skipped.join('；')}`);
        return;
      }
      if (!text && !attachments.length) return;
      if (skipped.length) {
        await send(`⚠ 部分附件未接收：${skipped.join('；')}`);
      }
    }

    log(`[onebot] ${peerId} ← ${router.isDesktopBound?.(peerId) ? '[App]' : text.slice(0, 60)}${attachments.length ? ` [+${attachments.length} 附件]` : ''}`);

    try {
      await router.handle(peerId, text, send, attachments, data.message_id);
    } catch (e) {
      log('[onebot] 处理异常', e?.stack || String(e));
      await send(`⚠ 接线员内部错误：${e.message || e}`);
    }
  }

  function connect() {
    if (closedByUs) return;
    log(`[onebot] 连接 ${url} …`);
    try {
      ws = new WebSocket(fullUrl);
    } catch (e) {
      log('[onebot] 构造 WebSocket 失败', e.message);
      return scheduleRetry();
    }
    ws.addEventListener('open', () => {
      retry = 0;
      lastConnectedAt = Date.now();
      lastActivityAt = Date.now();
      startHeartbeat();
      log('[onebot] 已连接');
    });
    ws.addEventListener('message', (ev) => {
      lastActivityAt = Date.now();
      const raw = typeof ev.data === 'string' ? ev.data : ev.data?.toString?.() ?? '';
      onEvent(raw);
    });
    ws.addEventListener('error', () => {
      /* close 里统一处理 */
    });
    ws.addEventListener('close', () => {
      stopHeartbeat();
      log('[onebot] 连接断开');
      for (const p of pendingActions.values()) p.reject(new Error('连接断开'));
      pendingActions.clear();
      scheduleRetry();
    });
  }

  function scheduleRetry() {
    if (closedByUs) return;
    const delay = Math.min(30000, 1000 * 2 ** Math.min(retry++, 5));
    setTimeout(connect, delay);
  }

  connect();

  return {
    stop() {
      closedByUs = true;
      stopHeartbeat();
      try {
        ws?.close();
      } catch {}
    },
    status() {
      return {
        enabled: true,
        connected: Boolean(ws && ws.readyState === 1),
        url,
        retryCount: retry,
        lastConnectedAt,
        lastPongAt,
        heartbeatFails: hbFails,
      };
    },
  };
}
