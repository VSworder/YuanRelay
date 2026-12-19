#!/usr/bin/env node
// 入口：加载配置 → 起控制台 → （可选）起 OneBot。
import { loadConfig, checkPaths, DATA_DIR, CONFIG_PATH } from './config.js';
import path from 'node:path';
import { loadState, getState, saveState } from './state.js';
import { Router } from './router.js';
import { log } from './log.js';
import { startConsole } from './adapters/console.js';
import { startOneBot } from './adapters/onebot.js';
import { startTelegram } from './adapters/telegram.js';
import { startDiscord } from './adapters/discord.js';
import { startFeishu } from './adapters/feishu.js';
import { ensureNoProxy } from './adapters/common.js';
import { acquireInstance } from './instance.js';
import { startControl } from './control.js';
import { startScheduler } from './notify.js';
import { sweepConsumedWorkspaceRules } from './handoff.js';
import { harnessIds } from './harnesses/index.js';
import fs from 'node:fs';

const args = process.argv.slice(2);
const consoleOnly = args.includes('--console-only');

// 单实例锁只针对接入 OneBot 的正式运行；--console-only 是本地调试，不占锁
const inst = consoleOnly ? { ok: true } : acquireInstance();
if (!inst.ok) {
  console.error(`接线员已经在运行了（pid ${inst.pid}）。先关掉那个窗口，或结束那个进程再启动。`);
  console.error(`如果确认没有在跑（比如刚重启过），删掉 ${path.join(DATA_DIR, 'relay.pid')} 再启动。`);
  process.exit(1);
}

const cfg = loadConfig();
ensureNoProxy();
loadState();

// 确认状态只在内存里：重启时把未完成的转述标成中断，前台下一轮能看到
let sweptTransfer = false;
for (const p of Object.values(getState().peers || {})) {
  const lt = p.lastTransfer;
  if (lt && (lt.status === 'pending' || lt.status === 'running')) {
    lt.status = 'interrupted';
    lt.finishedAt = Date.now();
    lt.notified = false;
    sweptTransfer = true;
  }
}
if (sweptTransfer) saveState();

// console 调试与正式 relay 共用数据目录会互相覆盖；有活着的正式进程就拒绝
if (consoleOnly && !args.includes('--allow-shared-data')) {
  const pidFile = path.join(DATA_DIR, 'relay.pid');
  try {
    const pid = parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10);
    let live = false;
    if (pid) {
      try {
        process.kill(pid, 0);
        live = true;
      } catch (e) {
        live = e.code === 'EPERM';
      }
    }
    if (live) {
      console.error(`正式 relay 正在运行（pid ${pid}），--console-only 会共用 data 目录。`);
      console.error('确认要并行调试就加 --allow-shared-data；否则先关掉正式 relay。');
      process.exit(1);
    }
  } catch {}
}

for (const p of checkPaths(cfg)) log('[warn]', p);

// 默认工作区目录：新会话不再落在用户主目录
for (const hid of harnessIds) {
  const d = cfg[hid]?.defaultCwd;
  if (cfg[hid]?.enabled && d) {
    try {
      fs.mkdirSync(d, { recursive: true });
    } catch {}
  }
}

const router = new Router({ cfg, log });
// Keep the same agy object so in-flight jobs see a revoked grant before forwarding a reply.
// Other launcher settings (including channel and engine changes) still follow normal restart rules.
if (!consoleOnly && cfg.agy?.enabled) {
  fs.watchFile(CONFIG_PATH, { interval: 750, persistent: false }, () => {
    try {
      const current = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')).agy;
      cfg.agy.desktopRelay = current?.enabled === true && current.includeDesktop !== false
        ? current.desktopRelay : undefined;
    } catch {
      cfg.agy.desktopRelay = undefined;
      log('[desktop] config unreadable, desktop access suspended');
    }
  });
}
let controlHandle = null;
let onebotHandle = null;
let telegramHandle = null;
let discordHandle = null;
let feishuHandle = null;
let handoffSweepTimer = null;
let closing = false;

function getOneBotStatus() {
  return (
    onebotHandle?.status?.() || {
      enabled: Boolean(!consoleOnly && cfg.onebot?.enabled),
      connected: false,
      url: cfg.onebot?.url || '',
      retryCount: 0,
      lastConnectedAt: null,
    }
  );
}

function getChannelsStatus() {
  return {
    onebot: getOneBotStatus(),
    telegram:
      telegramHandle?.status?.() || {
        enabled: Boolean(!consoleOnly && cfg.telegram?.enabled),
        connected: false,
      },
    discord:
      discordHandle?.status?.() || {
        enabled: Boolean(!consoleOnly && cfg.discord?.enabled),
        connected: false,
      },
    feishu:
      feishuHandle?.status?.() || {
        enabled: Boolean(!consoleOnly && cfg.feishu?.enabled),
        connected: false,
      },
  };
}

function shutdown() {
  if (closing) return;
  closing = true;
  log('退出。');
  try {
    router.shutdown();
  } catch {}
  for (const h of [onebotHandle, telegramHandle, discordHandle, feishuHandle]) {
    try {
      h?.stop?.();
    } catch {}
  }
  try {
    if (handoffSweepTimer) clearInterval(handoffSweepTimer);
  } catch {}
  try {
    controlHandle?.server?.close();
  } catch {}
  process.exit(0);
}

// 本地控制面：只绑 127.0.0.1。正式运行始终开启（至少提供 /health 与 /shutdown 给托盘）；
// console 调试时端口 +1，避免和正式运行的 relay 撞。
const dispatchEnabled = Boolean(cfg.dispatch?.enabled);
if (dispatchEnabled || !consoleOnly) {
  if (consoleOnly) cfg.dispatch.controlPort = (cfg.dispatch.controlPort || 3101) + 1;
  if (dispatchEnabled) {
    try {
      fs.mkdirSync(cfg.dispatch.cwd, { recursive: true });
    } catch {}
  }
  controlHandle = startControl({
    router,
    cfg,
    log,
    dispatchEnabled,
    onShutdown: shutdown,
    getOneBotStatus,
    getChannelsStatus,
  });
}

startConsole({ router, log });

if (!consoleOnly) startScheduler({ router, cfg, log });

// 轻巡检：桌面原会话读完同步规则后自动清理 .agents/rules/projectyuan-remote-handoff.md（纯本地 stat，零模型消耗）
if (!consoleOnly) {
  const runSweep = () => {
    try {
      sweepConsumedWorkspaceRules(cfg, log);
    } catch {}
  };
  const initTimer = setTimeout(runSweep, 5000);
  if (initTimer.unref) initTimer.unref();
  handoffSweepTimer = setInterval(runSweep, 60000);
  if (handoffSweepTimer.unref) handoffSweepTimer.unref();
}

if (!consoleOnly) {
  let startedChannels = 0;
  if (cfg.onebot?.enabled) {
    onebotHandle = startOneBot({ router, cfg: cfg.onebot, log });
    startedChannels++;
  }
  if (cfg.telegram?.enabled) {
    telegramHandle = startTelegram({ router, cfg: cfg.telegram, log });
    startedChannels++;
  }
  if (cfg.discord?.enabled) {
    discordHandle = startDiscord({ router, cfg: cfg.discord, log });
    startedChannels++;
  }
  if (cfg.feishu?.enabled) {
    feishuHandle = startFeishu({ router, cfg: cfg.feishu, log });
    startedChannels++;
  }
  if (startedChannels === 0) {
    log('[channels] 未启用任何外部消息通道（可在启动器或 config.json 启用 onebot / telegram / discord / feishu）');
  }
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
