// 配置：<安装目录>\config.json，缺省自动生成。
// 默认值全部按"安装位置 + 系统环境"推导，不写死某台机器；setup.ps1 会探测后覆盖。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CONFIG_PATH = path.join(ROOT, 'config.json');
// RELAY_DATA_DIR：本地调试/测试用独立数据目录，正式运行不设置
export const DATA_DIR = process.env.RELAY_DATA_DIR || path.join(ROOT, 'data');
export const OUT_DIR = path.join(DATA_DIR, 'out');
export const STATE_PATH = path.join(DATA_DIR, 'state.json');
export const LOG_PATH = path.join(DATA_DIR, 'relay.log');
// 中性默认工作区：不要把新会话的 cwd 设成用户主目录
export const DEFAULT_WORKSPACE = path.join(ROOT, 'workspaces', 'default');

const HOME = os.homedir();
const CC_HOME = process.env.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude');
const DSH_HOME = process.env.DSH_HOME || path.join(HOME, '.dsh');
export const DSH_WORKSPACE_PATH = path.join(DSH_HOME, 'storages', 'workspace.json');
const CODEX_HOME = process.env.CODEX_HOME || path.join(HOME, '.codex');
const OPENCODE_DATA = process.env.XDG_DATA_HOME
  ? path.join(process.env.XDG_DATA_HOME, 'opencode')
  : path.join(HOME, '.local', 'share', 'opencode');

export function defaultConfig() {
  return {
    replyLimit: 4000,
    autoFileThreshold: 3200, // 业务会话回复超此字数且支持发文件时，自动发成 .md 附件（0 = 关闭）
    defaultHarness: 'cc', // 与 setup 一致；dsh 默认关闭时不能当默认
    runTimeoutMs: 1800000,
    maxQueue: 3,
    progressNoticeMs: 20000, // 跑起来 20s 还没回，先报一次“还在跑”
    progressRepeatMs: 60000, // 之后每 60s 报一次
    inboxDeleteAfterRun: false, // 暂存区：按消息分子目录，超过 TTL 再清
    inboxTtlMs: 600000, // 旧附件目录保留 10 分钟
    autoUnbindMs: 180000, // 3 分钟无互动自动解绑；0 = 关闭
    cc: {
      enabled: true,
      command: 'claude', // setup 会替换成探测到的绝对路径
      commandArgs: [], // setup 在 .cmd 垫片场景下写 node + cli.js
      projectsDir: path.join(CC_HOME, 'projects'),
      permissionMode: 'acceptEdits',
      // -p 模式没有宿主可以弹窗，这些工具必须预授权，否则远程一律被拒。
      // 只放只读类 + 联网；跑构建、删文件等高风险操作要在电脑前做。
      allowedTools: [
        'WebSearch',
        'WebFetch',
        'Bash(git status:*)',
        'Bash(git diff:*)',
        'Bash(git log:*)',
      ],
      // 实测：CC 的静态分析会放行项目目录内的删除，所以远程必须显式禁掉
      disallowedTools: [
        'Bash(rm:*)',
        'Bash(rmdir:*)',
        'Bash(git push:*)',
        'Bash(git reset:*)',
        'Bash(git clean:*)',
        'PowerShell(Remove-Item:*)',
        'PowerShell(rm:*)',
        'PowerShell(rmdir:*)',
      ],
      defaultCwd: DEFAULT_WORKSPACE,
      extraArgs: [],
    },
    dsh: {
      enabled: false, // setup 探测到 binJs 才打开
      nodePath: process.execPath,
      binJs: '', // setup 探测：npm root -g\@deepseek-ai\dsh\lib\bin.js
      sessionsDir: path.join(DSH_HOME, 'sessions'),
      profile: 'headless',
      transport: 'acp',
      acpProfile: 'acp',
      acpPermission: 'deny', // 沙箱外的权限请求默认拒绝；需要时在 config 里显式放行
      defaultCwd: DEFAULT_WORKSPACE,
      registerInWorkspace: true,
      extraArgs: [],
    },
    agy: {
      enabled: false, // setup 探测到才打开
      command: 'agy',
      includeDesktop: true, // 只读枚举 Antigravity 桌面版会话（~/.gemini/antigravity/brain）
      defaultCwd: DEFAULT_WORKSPACE,
      extraArgs: ['--print-timeout', '30m'],
    },
    codex: {
      enabled: false, // setup 探测到才打开
      command: 'codex',
      commandArgs: [],
      codexHome: CODEX_HOME,
      sessionsDir: path.join(CODEX_HOME, 'sessions'),
      sandboxMode: 'workspace-write', // 保守沙箱：仅允许工作区写入，拒绝越权破坏
      approvalPolicy: 'never', // 非交互远程模式关闭人工审批阻塞
      model: '', // 留空用 Codex 默认模型
      defaultCwd: DEFAULT_WORKSPACE,
      extraArgs: [],
    },
    opencode: {
      enabled: false, // setup 探测到才打开
      command: 'opencode',
      commandArgs: [],
      dbPath: path.join(OPENCODE_DATA, 'opencode.db'),
      model: '', // 可选 provider/model（如 opencode/deepseek-v4.1-flash-free），留空用 OpenCode 默认
      agent: '', // 可选 agent 名，留空用默认
      defaultCwd: DEFAULT_WORKSPACE,
      extraArgs: [],
    },
    onebot: {
      enabled: false,
      url: 'ws://127.0.0.1:3001',
      accessToken: '',
      allowUsers: [],
      allowGroups: [],
      heartbeatMs: 45000, // 应用层 get_status 探活间隔，连续超时自动重连（0 = 关闭）
    },
    telegram: {
      enabled: false,
      botToken: '',
      apiBase: 'https://api.telegram.org', // 可改反代地址
      allowUsers: [],
      allowGroups: [],
      pollTimeoutSec: 30,
      textChunkMax: 3800,
    },
    discord: {
      enabled: false,
      botToken: '',
      gatewayUrl: 'wss://gateway.discord.gg/?v=10&encoding=json',
      apiBase: 'https://discord.com/api/v10',
      allowUsers: [],
      allowChannels: [],
      textChunkMax: 1850,
    },
    feishu: {
      enabled: false,
      appId: '',
      appSecret: '',
      domain: 'feishu', // 'feishu'（国内 open.feishu.cn）或 'lark'（国际 open.larksuite.com）
      allowUsers: [],
      allowGroups: [],
      textChunkMax: 3500,
    },
    dispatch: {
      enabled: true,
      harness: 'cc', // 'cc' | 'agy'
      model: '', // 可选：切 agy 时传给 --model（留空用 CLI 默认模型）
      agyMode: '', // 可选：显式指定 agy --mode（'auto' | 'plan' | 'accept-edits'，留空不传）
      cwd: path.join(ROOT, 'dispatch'),
      charterPath: path.join(ROOT, 'dispatch', 'charter.md'),
      controlPort: 3101,
      controlToken: '',
      dailyEnabled: true,
      dailyAt: '22:30',
      tidyEnabled: true,
      tidyDay: 0,
      tidyAt: '21:00',
      tickMs: 60000,
      maxContextMB: 5,
      effort: 'medium', // 前台会话的思考强度：low / medium / high / xhigh / max（medium 兼顾工具准确与自然口语）
      isolateCc: true, // cc 前台隔离全局 CLAUDE.md 与默认编码提示词
      transferConfirmMs: 120000, // 跨会话转述等待用户确认的超时；超时自动取消
      handoffDirectLimit: 12000, // 分支接力清洗后总长 ≤ 此阈值直接全量无损直灌，超出则冷压热保
      handoffHotTurns: 8, // 分支接力热上下文保留条数（默认 8 条消息 = 最近 4 轮完整问答）
      handoffDeltaLimit: 8000, // 持久兄弟双向同步时，桌面端新增增量直灌字数上限（超出走冷压热保）
      allowedRoots: [], // /new 绝对路径白名单；空 = 不限制（兼容旧配置）
    },
    balance: {
      enabled: true,
      settingsPath: path.join(CC_HOME, 'settings.json'),
      endpoint: 'https://api.deepseek.com/user/balance',
      lowThreshold: 20,
    },
  };
}

function deepMerge(base, extra) {
  if (Array.isArray(base) || Array.isArray(extra)) return extra ?? base;
  if (base && extra && typeof base === 'object' && typeof extra === 'object') {
    const out = { ...base };
    for (const k of Object.keys(extra)) out[k] = deepMerge(base[k], extra[k]);
    return out;
  }
  return extra === undefined ? base : extra;
}

export function loadConfig() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const defaults = defaultConfig();
  if (!fs.existsSync(CONFIG_PATH)) {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(defaults, null, 2), 'utf8');
    console.log(`[config] 已生成默认配置：${CONFIG_PATH}`);
    return defaults;
  }
  let user = {};
  try {
    user = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (e) {
    throw new Error(`config.json 解析失败：${e.message}`);
  }
  return deepMerge(defaults, user);
}

/** 安全热更新 config.json 中的 dispatch 子字段（先备份 .bak；测试沙箱 RELAY_DATA_DIR 下不落盘真实配置） */
export function patchDispatchConfig(patch) {
  if (!patch || typeof patch !== 'object') return { ok: false, persisted: false };
  if (process.env.RELAY_DATA_DIR) return { ok: true, persisted: false };
  try {
    let cur = {};
    if (fs.existsSync(CONFIG_PATH)) {
      fs.copyFileSync(CONFIG_PATH, `${CONFIG_PATH}.bak`);
      cur = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    }
    cur.dispatch = { ...(cur.dispatch || {}), ...patch };
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(cur, null, 2) + '\n', 'utf8');
    return { ok: true, persisted: true };
  } catch (e) {
    return { ok: false, persisted: false, error: e.message };
  }
}

function resolvesCommand(p) {
  if (!p) return false;
  if (fs.existsSync(p)) return true;
  if (/[\\/]/.test(String(p))) return false;
  try {
    // 裸命令名：交给 PATH 解析（where.exe 找不到会返回非零）
    execFileSync('where', [p], { stdio: 'ignore', windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

export function checkPaths(cfg) {
  const problems = [];
  const must = [
    ['cc', cfg.cc?.enabled, cfg.cc?.command],
    ['dsh', cfg.dsh?.enabled, cfg.dsh?.binJs],
    ['agy', cfg.agy?.enabled, cfg.agy?.command],
    ['codex', cfg.codex?.enabled, cfg.codex?.command],
    ['opencode', cfg.opencode?.enabled, cfg.opencode?.command],
  ];
  for (const [name, enabled, p] of must) {
    if (!enabled) continue;
    if (!p) {
      problems.push(`${name}: 未配置可执行文件（先跑 setup.bat 探测）`);
      continue;
    }
    if (!resolvesCommand(p)) problems.push(`${name}: 找不到 ${p}`);
  }
  return problems;
}
