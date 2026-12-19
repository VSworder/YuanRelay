#!/usr/bin/env node
// 极简 MCP stdio 服务：把 relay 控制面包装成四个工具。
// 不引第三方依赖；按行分隔的 JSON-RPC。
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { DATA_DIR, CONFIG_PATH } from './config.js';
import { remember, listTodos, todoDone, recall, forget, dropTodo } from './memory.js';
import { harnessIds } from './harnesses/index.js';

function readLiveDispatchConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return raw && raw.dispatch ? raw.dispatch : {};
  } catch {
    return {};
  }
}

function resolveUrlBase() {
  if (process.env.RELAY_URL) return process.env.RELAY_URL;
  const d = readLiveDispatchConfig();
  return `http://127.0.0.1:${d.controlPort || 3101}`;
}

function resolveToken() {
  if (process.env.RELAY_TOKEN) return process.env.RELAY_TOKEN;
  const d = readLiveDispatchConfig();
  if (d.controlToken) return String(d.controlToken).trim();
  try {
    return fs.readFileSync(path.join(DATA_DIR, 'control-token'), 'utf8').trim();
  } catch {
    return '';
  }
}

function resolvePeer() {
  if (process.env.RELAY_PEER) return process.env.RELAY_PEER;
  try {
    return fs.readFileSync(path.join(DATA_DIR, 'dispatch-peer'), 'utf8').trim();
  } catch {
    return '';
  }
}

async function api(pathname, method = 'GET', body) {
  const peerId = resolvePeer();
  const res = await fetch(`${resolveUrlBase()}${pathname}`, {
    method,
    headers: { 'x-control-token': resolveToken(), 'content-type': 'application/json' },
    body: body ? JSON.stringify({ ...body, peer: peerId }) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

// 本子工具在进程内直接调 memory.js：ok:false 必须映射成非 200，否则 MCP 层 isError=false
function memResult(r) {
  return r && r.ok === false ? { status: 400, data: r } : { status: 200, data: r };
}

const TOOLS = [
  {
    name: 'relay_list_sessions',
    description:
      '列出或搜索会话，按最近活跃排序。不传 harness 时默认只计数，有 query 或 workspace 时跨引擎搜索。agy 桌面项保留 readOnly，只有 desktopAccess.authorized=true 可用完整 id 绑定原会话。connected 表示近期连接，pending 表示在途或待核对。pairedBranch 是独立分支，须用户明确选择。',
    inputSchema: {
      type: 'object',
      properties: {
        harness: { type: 'string', enum: harnessIds, description: '可选：限定某家；不传且带 query/workspace 时跨全部引擎搜' },
        query: { type: 'string', description: '可选：按标题/路径/id 关键词搜索（支持空格分词）' },
        workspace: { type: 'string', description: '可选：按工作区名或路径子串过滤（如 MyApp / Desktop）' },
        limit: { type: 'number', description: '最多几条，默认 10' },
      },
    },
  },
  {
    name: 'relay_bind',
    description:
      '只在用户明确要切换时，先 list 再用完整 id 绑定。桌面原会话要求 desktopAccess.authorized=true，绑定只切换目标，下一条纯文本才作为本人发言。离线或有待核对项要说明，失败不能自行改走分支。',
    inputSchema: {
      type: 'object',
      properties: {
        harness: { type: 'string', enum: harnessIds },
        id: { type: 'string', description: '会话 id 或前几位前缀' },
      },
      required: ['harness', 'id'],
    },
  },
  {
    name: 'relay_transfer',
    description:
      '仅用户明确选择转述或分支接力时调用，不用于桌面原会话续聊。1) toId 为已有会话 id 时，把源会话前情提要与最近回答转给目标会话；2) toId="new" 时启动「分支接力」（冷压热保无损打包源会话上下文，默认优先同 harness 建 1 对 1 持久兄弟，例如 agy 桌面版优先接力到 agy CLI，仅在用户明确指定或源引擎不可用时换其他引擎；在目标引擎新开或复用兄弟并自动绑定，同时向工作区写入 .agents/rules/projectyuan-remote-handoff.md 方便桌面端自动同步）。均会先发确认卡片，用户回「确认转述」后才执行。',
    inputSchema: {
      type: 'object',
      properties: {
        fromHarness: { type: 'string', enum: harnessIds },
        fromId: { type: 'string' },
        toHarness: { type: 'string', enum: harnessIds },
        toId: { type: 'string', description: '目标会话 id，或填 "new" 从源会话拉起全新分支接力会话' },
        toWorkspace: {
          type: 'string',
          description:
            '可选（仅 toId="new" 时有效）：同工作区接力时请留空不要传，后端会自动继承源会话官方精准工作区；仅当用户明确要求换到另一个工作区时再传完整绝对路径',
        },
        forceNew: {
          type: 'boolean',
          description:
            '可选（仅 toId="new" 时有效，默认 false）：若源会话已有同向存活的持久兄弟，默认复用该兄弟并只同步桌面端新增增量；仅当用户明确要求重开一条全新兄弟会话时传 true',
        },
        recap: {
          type: 'string',
          description: '可选：2~3 句纯事实前情提要（≤400字），交代源会话前面讨论的脉络与前提，不带指令口气',
        },
        contextTurns: {
          type: 'number',
          description: '可选：携带源会话问答轮数（1~3，默认 1；最后一条回答过短时可设 2）',
        },
        includeTools: {
          type: 'boolean',
          description: '可选：是否把源会话精简操作轨迹（改过的文件/跑过的命令）一并转过去，默认 true',
        },
        attachments: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：随转述一起递交给目标会话的本地文件路径列表（最多 5 个，支持 .relay-inbox/.relay-outbox/白名单工作区文件）',
        },
        note: { type: 'string', description: '附带给目标的一句话要求，默认"接着这个讨论继续"' },
      },
      required: ['fromHarness', 'fromId', 'toHarness', 'toId'],
    },
  },
  {
    name: 'relay_transfer_status',
    description:
      '查最近一次跨会话转述的状态和结果摘要（pending / running / done / failed / cancelled / expired / interrupted）。用户问“转述好了吗”时用。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'relay_screenshot',
    description:
      '给屏幕或指定窗口拍一张照并发给对方（锁屏时截不到），也可用 mode="list" 先列出当前可见窗口与显示器（不发图）。只在对方要看屏幕/窗口时用。',
    inputSchema: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['all', 'primary', 'active', 'window', 'monitor', 'list'],
          description: '默认 all（全桌面）；list=仅列可见窗口不发图；window=拍指定标题窗口；active=当前焦点窗口；primary=主屏；monitor=指定序号屏',
        },
        window: { type: 'string', description: 'mode="window" 时必填：目标窗口标题关键字（模糊匹配，如 QQ / Code / Unity）' },
        monitor: { type: 'number', description: 'mode="monitor" 时可选：显示器序号（从 0 开始）' },
      },
    },
  },
  {
    name: 'relay_find_files',
    description:
      '在允许的工作区白名单（如 Desktop / Projects）内按关键词模糊查找文件，按最近修改时间倒序返回路径与大小（不读文件内容，自动跳过敏感配置和密钥）。',
    inputSchema: {
      type: 'object',
      properties: {
        workspace: { type: 'string', description: '可选：工作区名（如 Desktop）或子目录名' },
        query: { type: 'string', description: '可选：文件名关键词（支持空格分词）' },
        limit: { type: 'number', description: '最多返回条数，默认 10，上限 15' },
      },
    },
  },
  {
    name: 'relay_send_text_file',
    description:
      '将你整理/生成的文本内容（如 .md / .txt / .csv / .json / .html / .svg / .py 等，≤2MB）写入受控出件箱并直接以文件附件发送给对方（当前消息通道）。',
    inputSchema: {
      type: 'object',
      properties: {
        filename: { type: 'string', description: '文件名（不含路径，如 会议纪要.md）' },
        content: { type: 'string', description: '完整文本内容' },
      },
      required: ['filename', 'content'],
    },
  },
  {
    name: 'relay_send_file',
    description:
      '把本机文件或刚生成的图片发给对方（当前消息通道）。出件箱/入件箱/当前 agy 会话生成的图片直接发送；工作区白名单内的现成文件会先发确认卡片，等用户回「确认发送」后再上传。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件绝对路径（或相对前台工作区的路径）' },
        asImage: { type: 'boolean', description: '可选：图片默认按图片直发；设 false 则按原文件上传' },
      },
      required: ['path'],
    },
  },
  {
    name: 'relay_unbind',
    description: '解除绑定，用户回到前台。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'relay_session_tail',
    description:
      '读某条会话的对话原文（支持 cc / dsh / agy / codex / opencode）。默认读最近 4 轮紧凑截断；传 query 可在历史中按关键词翻旧账（扫最多 4MB）；传 includeTools=true 可附带每轮调用的工具/文件/命令精简轨迹。',
    inputSchema: {
      type: 'object',
      properties: {
        harness: { type: 'string', enum: harnessIds },
        id: { type: 'string' },
        limit: { type: 'number', description: '最多几条，默认 4（带 query 时默认 6）' },
        query: { type: 'string', description: '可选：按关键词翻找历史轮次（支持空格分词）' },
        includeTools: { type: 'boolean', description: '可选：true 时附带每轮调用的工具/文件/命令精简摘要（默认 false）' },
        full: { type: 'boolean', description: '可选：true 时放宽截断看更长原文' },
      },
      required: ['harness', 'id'],
    },
  },
  {
    name: 'relay_status',
    description:
      '查看当前绑定及 desktopAccess、是否正在跑任务（含最近工具操作，等待工具结果不能推断为待审批）、前台自身运行态（引擎/模型/档位/能力/白名单）以及本机健康快照（CPU/内存/磁盘/电源/高占用进程）。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'relay_new',
    description:
      '在指定工作区开一个新会话。workspace 可以是工作区名（如 Desktop）或完整路径；不给则用当前绑定会话的工作区。开好后对方下一句话作为开场。',
    inputSchema: {
      type: 'object',
      properties: {
        harness: { type: 'string', enum: harnessIds },
        workspace: { type: 'string' },
      },
    },
  },
  {
    name: 'relay_balance',
    description: '查余额与额度：返回 DeepSeek API 余额（总额/赠送/充值）以及已启用的 Antigravity (agy) 各模型池 5 小时/周剩余额度与重置时间。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'relay_remember',
    description:
      '往本子上记一笔。kind=pref（偏好）/doing（正在做）/todo（待办）。' +
      'todo 可带 due（18:45 / 30分钟后）；循环提醒用 recur=daily|weekly（此时 due 当"几点"，weekly 可带 weekday 0-6）。' +
      'profile（关于对方的事实）只读，不要写；要记就建议用户手动编辑 data/profile.md。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['pref', 'doing', 'todo'] },
        text: { type: 'string' },
        due: { type: 'string', description: '仅 todo 用：提醒时间，或循环提醒的"几点"' },
        recur: { type: 'string', enum: ['daily', 'weekly'], description: '循环提醒' },
        weekday: { type: 'number', description: 'weekly 用，0=周日' },
      },
      required: ['kind', 'text'],
    },
  },
  {
    name: 'relay_todos',
    description: '列出本子上的待办。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'relay_todo_done',
    description: '把某条待办勾掉（循环待办勾掉即停止循环）。',
    inputSchema: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] },
  },
  {
    name: 'relay_todo_drop',
    description: '直接删掉一条待办（连记录一起删，用于整理本子）。',
    inputSchema: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] },
  },
  {
    name: 'relay_forget',
    description: '从本子里删掉一条（按原文精确匹配）。kind = pref / doing。profile 只读，不能删。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['pref', 'doing'] },
        text: { type: 'string' },
      },
      required: ['kind', 'text'],
    },
  },
  {
    name: 'relay_recall',
    description: '在本子上按关键词翻找（偏好/在做/待办）。',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
  },
];

async function callTool(name, args = {}) {
  const peerId = resolvePeer();
  if (name === 'relay_list_sessions') {
    const query = String(args.query || '').trim();
    const workspace = String(args.workspace || '').trim();
    const lim = String(args.limit || 10);
    if (!args.harness) {
      if (query || workspace) {
        const items = [];
        let totalMatched = 0;
        for (const h of harnessIds) {
          const q = new URLSearchParams({ harness: h, limit: lim, peer: peerId });
          if (query) q.set('query', query);
          if (workspace) q.set('workspace', workspace);
          const { status, json } = await api(`/sessions?${q.toString()}`);
          if (status === 200 && Array.isArray(json.items)) {
            items.push(...json.items);
            totalMatched += json.matched ?? json.items.length;
          }
        }
        return { status: 200, data: { query: query || undefined, workspace: workspace || undefined, totalMatched, items } };
      }
      const counts = {};
      for (const h of harnessIds) {
        const q = new URLSearchParams({ harness: h, limit: '1', peer: peerId });
        const { json } = await api(`/sessions?${q.toString()}`);
        counts[h] = json.total ?? null;
      }
      return { status: 200, data: { counts } };
    }
    const q = new URLSearchParams({ harness: args.harness, limit: lim, peer: peerId });
    if (query) q.set('query', query);
    if (workspace) q.set('workspace', workspace);
    const { status, json } = await api(`/sessions?${q.toString()}`);
    return { status, data: json };
  }
  if (name === 'relay_bind') {
    const { status, json } = await api('/bind', 'POST', { harness: args.harness, id: args.id });
    return { status, data: json };
  }
  if (name === 'relay_screenshot') {
    const { status, json } = await api('/screenshot', 'POST', {
      mode: args.mode,
      window: args.window,
      monitor: args.monitor,
    });
    return { status, data: json };
  }
  if (name === 'relay_find_files') {
    const { status, json } = await api('/find_files', 'POST', {
      workspace: args.workspace,
      query: args.query,
      limit: args.limit,
    });
    return { status, data: json };
  }
  if (name === 'relay_send_text_file') {
    const { status, json } = await api('/send_text_file', 'POST', {
      filename: args.filename,
      content: args.content,
    });
    return { status, data: json };
  }
  if (name === 'relay_send_file') {
    const { status, json } = await api('/send_file', 'POST', {
      path: args.path,
      asImage: args.asImage,
    });
    return { status, data: json };
  }
  if (name === 'relay_transfer') {
    const { status, json } = await api('/transfer', 'POST', {
      from: { harness: args.fromHarness, id: args.fromId },
      to: {
        harness: args.toHarness,
        id: args.toId,
        ...(args.toWorkspace ? { workspace: args.toWorkspace } : {}),
      },
      ...(args.forceNew !== undefined ? { forceNew: Boolean(args.forceNew) } : {}),
      recap: args.recap,
      contextTurns: args.contextTurns,
      includeTools: args.includeTools,
      attachments: args.attachments,
      note: args.note,
    });
    return { status, data: json };
  }
  if (name === 'relay_transfer_status') {
    const { status, json } = await api('/transfer_status', 'POST', {});
    return { status, data: json };
  }
  if (name === 'relay_session_tail') {
    const { status, json } = await api('/tail', 'POST', {
      harness: args.harness,
      id: args.id,
      limit: args.limit,
      query: args.query,
      includeTools: args.includeTools,
      full: args.full,
    });
    return { status, data: json };
  }
  if (name === 'relay_unbind') {
    const { status, json } = await api('/unbind', 'POST', {});
    return { status, data: json };
  }
  if (name === 'relay_status') {
    const { status, json } = await api(`/status?peer=${encodeURIComponent(peerId)}`);
    return { status, data: json };
  }
  if (name === 'relay_balance') {
    const { status, json } = await api('/balance');
    return { status, data: json };
  }
  if (name === 'relay_new') {
    const { status, json } = await api('/new', 'POST', { harness: args.harness, workspace: args.workspace });
    return { status, data: json };
  }
  if (name === 'relay_remember') {
    return memResult(remember(args.kind, args.text, args.due, { recur: args.recur, weekday: args.weekday }));
  }
  if (name === 'relay_todo_drop') {
    return memResult(dropTodo(args.id));
  }
  if (name === 'relay_forget') {
    return memResult(forget(args.kind, args.text));
  }
  if (name === 'relay_todos') {
    return { status: 200, data: { todos: listTodos() } };
  }
  if (name === 'relay_todo_done') {
    return memResult(todoDone(args.id));
  }
  if (name === 'relay_recall') {
    return { status: 200, data: { items: recall(args.query) } };
  }
  return { status: 404, data: { error: `unknown tool ${name}` } };
}

function respond(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}
function respondError(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.method === 'initialize') {
    return respond(msg.id, {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'relay-control', version: '0.1.0' },
    });
  }
  if (msg.method === 'notifications/initialized') return;
  if (msg.method === 'tools/list') return respond(msg.id, { tools: TOOLS });
  if (msg.method === 'tools/call') {
    const { name, arguments: args } = msg.params || {};
    try {
      const out = await callTool(name, args);
      return respond(msg.id, {
        content: [{ type: 'text', text: JSON.stringify(out.data) }],
        isError: out.status >= 400,
      });
    } catch (e) {
      return respond(msg.id, {
        content: [{ type: 'text', text: `控制面调用失败：${e.message}` }],
        isError: true,
      });
    }
  }
  if (msg.id !== undefined) respondError(msg.id, -32601, `unknown method ${msg.method}`);
});
