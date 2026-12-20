// The launcher owns the installation-wide language. Never inspect or translate user text.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './config.js';

const settings = path.join(DATA_DIR, 'launcher.json');
let lastVersion;
let language = 'zh';

export function isEnglish() {
  // Reload only when the launcher replaces its settings. Headless installs default to Chinese.
  try {
    const st = fs.statSync(settings, { throwIfNoEntry: false });
    if (!st) {
      lastVersion = undefined;
      language = 'zh';
    } else {
      const version = [st.ino, st.mtimeMs, st.ctimeMs, st.size].join('/');
      if (version !== lastVersion) {
        lastVersion = version;
        const data = JSON.parse(fs.readFileSync(settings, 'utf8').replace(/^\uFEFF/, ''));
        const code = String(data.language ?? 'zh').toLowerCase();
        if (code !== 'zh' && code !== 'en') throw new Error('Unsupported launcher language');
        language = code;
      }
    }
  } catch (e) {
    // Do not print JSON parse errors, which can contain snippets of a private config file.
    console.warn('[i18n] Cannot read launcher.json. Keeping ' + language + ' (' + (e.code || e.name) + ')');
  }
  return language === 'en';
}

// Keep the two languages adjacent. Substitute only named slots in the selected template.
export function tr(key, vars = {}) {
  const pair = messages[key];
  if (!pair) throw new Error('Unknown message: ' + key);
  return pair[isEnglish() ? 1 : 0].replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? ''));
}

const messages = {

  // Help, confirmations and session routing
  helpSessions: ["— 会话与路由 —", "— Sessions and routing —"],
  helpCounts: ["/h                 看各引擎会话数", "/h                 Show session counts by engine"],
  helpList: ["/h {engines}  看会话列表（支持 /h oc、/h cc all）", "/h {engines}  List sessions (also /h oc or /h cc all)"],
  helpBind: ["/u 3 / /u / /u 0   绑定第 3 条 / 看当前绑定 / 解绑", "/u 3 / /u / /u 0   Bind session 3, show current session or unbind"],
  helpNew: ["/new [引擎] [工作区] 新开会话（工作区可用短名或完整路径）", "/new [engine] [workspace]   Start a session by workspace name or path"],
  helpDirect: ["/cc 3 你好          不绑定，直接对第 3 条说话", "/cc 3 Hello        Message session 3 without binding"],
  helpChat: ["直接发文字           发给当前绑定的会话", "Send plain text to chat with the bound session."],
  helpEngines: ["— 引擎与接力 —", "— Engines and handoffs —"],
  helpEngine: ["/engine [cc|agy|on|off]  查看或热切前台引擎 / 纯指令模式", "/engine [cc|agy|on|off]   Check or change dispatcher mode"],
  helpModel: ["/model [模型|default]    查看或切换当前绑定会话的模型", "/model [model|default]    Check or change the model for this session"],
  helpEffort: ["/effort [low|medium|high|default]  切换当前会话推理强度（cc/codex）", "/effort [low|medium|high|default]   Set reasoning effort (cc/codex)"],
  helpHandoff: [
    "/handoff [clear|unlink]  查看/导出交接、清理规则或解绑兄弟（/交接）",
    "/handoff [clear|unlink]   Inspect or export a handoff, clear the rule or unlink the pair",
  ],
  helpBackground: [
    "/fork / /stopbg    CC 后台冲突时建副本继续 / 停掉后台进程",
    "/fork / /stopbg    Fork a background CC session or stop its background run",
  ],
  helpHome: ["/home              回前台总台（绑定时说「回前台」也可；兼容 /yxj）", "/home              Return to the dispatcher (alias /yxj)"],
  helpTools: ["— 状态与工具 —", "— Status and tools —"],
  helpStatus: ["/s                 状态（绑定 / 运行进度 / 本机健康）", "/s                 Show session, task and PC status"],
  helpStop: ["/stop              停掉正在跑的一轮", "/stop              Stop the current task"],
  helpLast: ["/last / /last file  重发上一轮输出 / 以文件发送全文", "/last / /last file   Resend the last reply as text or a file"],
  helpClean: [
    "/clean / /id       清空附件暂存区 / 看完整会话 id 与 cwd",
    "/clean / /id       Clear staged attachments or show the session ID and path",
  ],
  helpBalance: ["/余额              查 DeepSeek 余额与 Antigravity 额度", "/balance           Check DeepSeek balance and Antigravity quota"],
  helpNotebook: [
    "/本子 / /换页       查看全部记忆 / 前台换一页（本子不丢）",
    "/notebook / /reset   Show the notebook or start a fresh dispatcher chat with the same notebook",
  ],
  pendingSession: ["新会话（{engine}）", "New session ({engine})"],
  minutes: ["{count} 分钟", "{count} min"],
  seconds: ["{count} 秒", "{count} s"],
  transferWaiting: ["还有一条转述在等确认，先回复「确认转述」或「取消」", "A transfer is pending. Reply “confirm” or “cancel” first."],
  transferExpired: ["（转述确认超时，已取消）", "Transfer canceled because the confirmation timed out."],
  sendWaiting: ["还有一份文件在等发送确认，先回复「确认发送」或「取消」", "A file is waiting to be sent. Reply “confirm” or “cancel” first."],
  sendExpired: ["（文件发送确认超时，已取消）", "File send canceled because the confirmation timed out."],
  emptyMessage: ["（空消息）", "(Empty message)"],
  confirmed: ["已确认，正在执行…", "Confirmed. Starting now…"],
  unknownError: ["未知错误", "Unknown error"],
  transferFailed: ["转述失败：{error}", "Transfer failed — {error}"],
  canceled: ["已取消操作。", "Canceled."],
  transferSkipped: ["已取消待确认转述，继续处理当前消息。", "Pending transfer canceled. Processing your new message."],
  sent: ["已发送：{name}", "Sent {name}."],
  sendFailed: ["⚠ 文件发送失败：{error}", "⚠ Could not send the file. {error}"],
  sendCanceled: ["已取消发送文件。", "File send canceled."],
  sendSkipped: ["已取消文件发送，继续处理当前消息。", "File send canceled. Processing your new message."],
  here: ["我在这儿。", "I’m here."],
  unknownCommand: ["不认识指令 /{name}。发 /help 看指令表。", "Unknown command /{name}. Send /help for a list."],
  commandAttachment: [
    "附件只支持发给会话正文：先 /u 绑定，再直接发文件。",
    "To send an attachment, bind a session with /u first, then send the file without a command.",
  ],
  unknownCommandHint: ["不认识指令 /{name}。发送 /help 看指令表。", "Unknown command /{name}. Send /help for a list."],
  engines: ["接线员 · harness 一览", "YuanRelay · Engines"],
  disabledEngine: ["{id}  {label}（未启用）", "{id}  {label} (disabled)"],
  sessionCount: ["{id}  {label}  {n} 个会话", "{id}  {label}  Sessions: {n}"],
  listHint: ["看列表：{commands}", "List sessions with {commands}"],
  chooseEngine: ["不认识 {engine}。可选：{choices}", "Unknown engine “{engine}”. Choose from {choices}."],
  notEnabled: ["{hid} 未启用。", "{hid} is disabled."],
  noSessions: ["{hid}：没有可续接的会话。", "{hid} has no sessions to resume."],
  listAll: ["{hid} · 全部 {count} / 共 {total}", "{hid} · Showing {count} of {total}"],
  page: ["{hid} · 第 {p} 页（共 {count}）", "{hid} · Page {p} ({count} sessions)"],
  recent: ["{hid} · 最近 {count} / 共 {total}", "{hid} · Recent sessions ({count} of {total})"],
  emptyPage: ["{hid}：这一页是空的。", "{hid} · No sessions on this page."],
  listChanged: ["列表已更新，这次结果作废，请重发 /h。", "The list changed. Send /h again."],
  readOnly: ["  [桌面版·只读]", "  [Desktop · read-only]"],
  desktopCode: ["  [桌面Code]", "  [Desktop Code]"],
  noResume: ["  [桌面版·不能续]", "  [Desktop · cannot resume]"],
  showAll: ["（/h {hid} all 看全部）", " (/h {hid} all to list more)"],
  bindHint: ["绑定：/u 序号", "Bind with /u <number>."],
  unbound: ["已解绑。", "Unbound."],
  listFirst: ["先 /h <harness> 看列表，再 /u 序号。", "Send /h <engine> first, then /u <number>."],
  badIndex: ["序号超出范围（1–{count}）。", "Pick a number from 1 to {count}."],
  helpApproval: ["/审批             查看原会话审批，/y 四位码 批准一次，/n 四位码 拒绝（可附理由）", "/approval          Review a desktop request. Use /y CODE or /n CODE [reason] with the four-digit code."],
  mobileCard: [
    "反重力 · 命令审批 · {id} · 第 {step} 步\n工作区 {cwd}\n命令\n```\n{command}\n```\n核对命令后回复，剩余 {seconds} 秒。\n批准一次  /y {code}\n拒绝  /n {code}\n拒绝默认「取消」，可在码后加空格和理由。输错三次或过期后发 /审批 换码。",
    "Antigravity · Command review · {id} · Step {step}\nWorkspace {cwd}\nCommand\n```\n{command}\n```\nCheck the command. {seconds}s left.\nAllow once  /y {code}\nDeny  /n {code}\nAdd a reason after the code or use the default 取消 (Cancel). Use /approval after expiry or three wrong codes."
  ],
  mobileManual: ["无法安全定位或核对审批卡，未提交。请确认反重力已打开、侧栏有目标会话，停止操作窗口后发 /审批 重试。仍失败请在桌面处理。", "Cannot locate or verify the prompt. Nothing submitted. Keep Antigravity open with the conversation in the sidebar. Stop interacting with the window and use /approval, or review on desktop."],
  mobileInvalid: ["未提交。发 /审批 查看当前卡片，回复 /y 四位码 或 /n 四位码。", "Not submitted. Use /approval to check the card, then /y CODE or /n CODE."],
  mobileWrong: ["短码不匹配，还能试 {left} 次。", "Wrong code. Attempts remaining: {left}."],
  mobileExpired: ["短码已输错三次，未提交。请发 /审批 获取新码。", "Three incorrect codes. Nothing submitted. Use /approval for a new code."],
  mobileAllowed: ["已提交「仅允许本次」，执行结果以原会话回传为准。", "Submitted Allow once. Await the original conversation result."],
  mobileDenied: ["已提交拒绝，等待原会话回传。", "Submitted denial. Await the original conversation result."],
  mobileUnknown: ["未能确认提交结果，短码已作废。请在原会话核对，若仍有卡请手动处理。此步骤不会再发码或重试。", "Submission unconfirmed. Code consumed. Check the original conversation and handle any remaining prompt there. No new code or retry for this step."],
  desktopReviewScope: ["Antigravity · {project} · {id}\n", "Antigravity · {project} · {id}\n"],
  desktopReviewUnavailable: ["当前未绑定获授权的桌面原会话。可用 /h agy 查找 [App]，再用 /u 序号绑定。此处不能代批。", "No authorized desktop session bound. Find [App] with /h agy and bind with /u N. Chat cannot approve requests."],
  desktopReviewIdle: ["小渊没有跟踪中的任务。若电脑另有审批，请在原会话核对。", "No task tracked by Relay. Check the original session for other requests."],
  desktopReviewExplicit: ["桌面正在等待你的审批。", "The desktop is waiting for your approval."],
  desktopReviewPossible: ["正在等待工具结果，尚不能确认有审批。", "Waiting for a tool result. No approval prompt confirmed."],
  desktopReviewUnknown: ["暂未确认审批状态。用 /s 核对进度，勿重发。", "Approval state unknown. Check /s before retrying."],
  desktopReviewHint: ["\n工具可能仍在执行。若需核对桌面审批，发 /审批。", "\nThe tool may still be running. Use /approval to check review options."],
  desktopReviewWhere: [
    "\n当前没有可操作的短码。确认有命令审批后，小渊会尝试自动切换到原会话。可发 /审批 再查。",
    "\nNo actionable code. Relay will try to open the original conversation for a verified command prompt. Use /approval to check again."
  ],
  desktopRevoked: ["当前原会话未获授权，无法发送。用 /u 0 解绑，或在启动器核对授权。", "Desktop access unavailable. Unbind with /u 0 or check launcher access."],
  desktopFullId: ["请从最新会话列表取完整 ID 绑定桌面原会话。", "Use the full desktop ID from the latest session list."],
  desktopBound: ["已绑定桌面原会话 {id}。下一条纯文本会以你的身份发送。/stop 只停止等待，已送达的任务需在桌面停止。", "Bound to desktop session {id}. Your next text is sent as you. /stop stops waiting. Stop submitted tasks on the desktop."],
  desktopPending: ["\n有在途或待核对的消息，请先发 /s，勿重发。", "\nA message is pending. Check /s before sending again."],
  desktopOffline: ["\n暂未收到桌面连接，请先打开 Antigravity。", "\nNo recent desktop connection. Open Antigravity first."],
  desktopBindFirst: ["本条未发送。先用 /u {n} 绑定桌面原会话，再发纯文本。", "Not sent. Bind with /u {n} first, then send plain text."],
  readOnlyNotice: [
    "这条桌面版只读记录（{id}）当前无法接续。请在启动器「管理桌面增强」核对账号、项目和原会话。\n",
    "Desktop session {id} is read-only here. Check the account, project and conversation under Manage desktop access.\n",
  ],
  branchHint: [
    "若想另开分支，可明确告诉前台「分支接力」。",
    "Ask the dispatcher to hand it off to a new agy or cc session. The new branch carries over the context and syncs progress back to the same workspace.",
  ],
  bound: [
    "已绑定 {harness} · {cwd} · {id}\n「{title}」\n直接发文字即可。",
    "Bound to {harness} · {cwd} · {id}\n“{title}”\nSend a message to continue.",
  ],
  workspaceChoices: ["\n可用工作区：{choices}", "\nAvailable workspaces: {choices}"],
  noWorkspace: [
    "找不到工作区「{name}」。{choices}\n也可以写完整路径。",
    "Workspace “{name}” was not found.{choices}\nYou can also enter a full path.",
  ],
  noDshGroup: ["（不在 DSH 工作区清单里，会显示为未分组）", " (not in the DSH workspace list, so it will appear under Ungrouped)"],
  rootDenied: ["路径不在允许的工作区根里。可用根：{roots}", "Workspace outside the allowed roots. Choose a path under {roots}."],
  newSession: [
    "已切到新会话（{hid} · {cwd}{note}）。下一条消息作为开场。",
    "Ready for a new session ({hid} · {cwd}{note}). Send your first message to start it.",
  ],
  bindForFork: ["先绑定一个会话，再 /fork。", "Bind a session before using /fork."],
  noFork: ["只有 cc 支持 fork；{engine} 没有副本模式。", "Only cc supports /fork. {engine} cannot fork a session."],
  fork: [
    "已切到分支模式：下一条消息在副本里继续，原会话 {id} 不动。\n发完会自动绑到副本上。",
    "The next message continues in a copy. The original session {id} stays intact.\nYou will switch to the copy automatically.",
  ],
  bindFirst: ["先绑定会话。", "Bind a session first."],
  noBackground: ["只有 cc 有后台会话这个概念。", "Only cc supports background sessions."],
  noBackgroundRun: ["{id} 不在后台列表里，直接发消息就行。", "{id} is not running in the background. Send a message to continue."],
  stopFailed: ["⚠ 停止失败（退出码 {code}）\n{detail}", "⚠ Could not stop the background session (exit code {code}).\n{detail}"],
  stoppedBackground: [
    "已停止后台会话 {id}。\n现在直接发消息，resume 的就是它本身，不会产生副本。",
    "Stopped background session {id}.\nYour next message resumes that session without creating a copy.",
  ],

  // Shared labels
  helpTitle: ["【接线员指令】", "[YuanRelay commands]"],
  helpCommands: ["【接线员指令 · 纯指令模式】", "[YuanRelay · command-only mode]"],
  fileLabel: ["文件", "file"],
  noItems: ["（空）", "(empty)"],
  defaultValue: ["默认", "default"],
  noEngines: ["无", "none"],
  useGlobal: ["沿用引擎全局配置", "engine settings"],
  ccDefault: ["(cc 默认模型)", "(default cc model)"],
  agyDefault: ["(agy CLI 默认模型)", "(default agy model)"],
  builtinEffort: ["模型内置", "model preset"],
  canDraw: ["支持生图", "image generation enabled"],
  textOnly: ["文字引擎", "text only"],
  builtinDrawing: ["支持（agy 内置）", "available in agy"],
  noDrawing: ["不支持（切 /engine agy 可用）", "unavailable (switch with /engine agy)"],
  persona: ["自定义 data/persona.md", "custom data/persona.md"],
  neutral: ["默认中性章程", "default neutral style"],
  queue: ["，另有 {count} 条排队", ", {count} more queued"],
  stoppedQueue: ["（含排队 {count} 条）", " (including {count} queued)"],
  noOutput: ["（没有输出）", "(No output)"],
  timedOut: ["（超时）", " (timed out)"],
  newLabel: ["新会话", "New session"],
  dispatcher: ["YuanRelay 前台", "YuanRelay dispatcher"],
  exitCode: ["退出码 {code}", "exit code {code}"],
  noQuery: ["未启用任何查询项", "no checks enabled"],
  quotaReset: ["（{at} 重置）", " (resets {at})"],
  powerAC: ["插电", "AC"],
  powerBattery: ["电池", "Battery"],
  diskFree: ["剩", " free"],
  canRun: ["（可直接执行命令/改文件）", " (can run commands and modify files)"],
  runWarning: ["（高权限，会在其工作区内直接执行）", " (elevated permissions, executes directly in its workspace)"],
  syncedCount: ["（已同步新增 {count} 条）", " (new messages synced: {count})"],
  ignored: ["（已自动忽略，不影响 Git）", " (excluded from Git)"],
  imageMode: ["以图片发送", "image"],
  fileMode: ["以文件附件发送", "file attachment"],
  defaultSuffix: ["（默认：{defaultModel}）", " (default: {defaultModel})"],

  // Engine, model, effort and handoff commands
  enabledMode: ["开启（前台={engine} · 模型={model} · 档位={effort}）", "on ({engine} · model {model} · effort {effort})"],
  disabledMode: ["已关闭（纯 / 指令模式）", "off (command-only)"],
  mode: ["前台模式：{mode}", "Dispatcher: {mode}"],
  imageSupport: ["生图能力：{cap}", "Image generation: {cap}"],
  style: ["风格层：{style}", "Style: {style}"],
  enabledEngines: ["已启用引擎：{engines}", "Enabled engines: {engines}"],
  engineUsage: ["用法：/engine cc   /engine agy [模型]   /engine off   /engine on", "Usage: /engine cc   /engine agy [model]   /engine off   /engine on"],
  engineOff: ["已热切换为纯 `/` 指令模式（关闭前台总台）。随时发 /engine on 可恢复。", "Command-only mode is on. Send /engine on to restore the dispatcher."],
  engineOn: ["已开启前台总台（当前：{engine} · {model}）。", "Dispatcher enabled ({engine} · {model})."],
  unsupportedDispatcher: ["前台仅支持 cc 或 agy（也可用 /engine on 或 /engine off）。", "Choose cc or agy, or send /engine on or /engine off."],
  disabledDispatcher: [
    "⚠ 引擎 {target} 尚未启用，请先在启动器或 config.json 中启用 {target}。",
    "⚠ {target} is disabled. Enable it in the launcher or config.json first.",
  ],
  groupSwitch: [
    "⚠ agy 前台仅限本人私聊使用，不支持群聊切换。",
    "⚠ The agy dispatcher is for personal DMs only. You cannot switch to it in a group.",
  ],
  engineChanged: [
    "已热切前台为 {engine}（模型：{model} · {cap}）。无需重启，本子与各引擎会话历史均已保留。",
    "Switched to {engine} ({model} · {cap}). No restart required. The notebook and each engine’s chat history are intact.",
  ],
  modelBind: [
    "当前未绑定会话。请先 /u 绑定会话（或 /new 准备新会话）；切换前台模型请用 /engine。",
    "Bind with /u or prepare a session with /new first. Use /engine to change the dispatcher model.",
  ],
  dshPreset: [
    "dsh 会话模型由其本地配置/会话预设决定，暂不支持按会话热切模型。",
    "DSH uses the session preset or ACP configuration. Per-session model changes are unavailable.",
  ],
  defaultModel: ["默认（{model}）", "Default ({model})"],
  currentModel: ["当前会话模型（{hid}）：{cur}", "Current model for {hid}: {cur}"],
  ccModels: ["本机 CC 配置可选模型：{models}{suffix}", "Locally configured CC models: {models}{suffix}"],
  modelUsage: ["用法：/model <模型名>   或   /model default（恢复默认）", "Usage: /model <id>   or   /model default to reset"],
  modelReset: ["已恢复当前 {hid} 会话模型为默认配置。", "Restored the default model for this {hid} session."],
  modelSet: [
    "已为当前 {hid} 会话切换模型：{model}（仅影响本会话，不改全局配置；/model default 可恢复）。",
    "Model for this {hid} session: {model}. Global settings are unchanged. Use /model default to reset.",
  ],
  effortBind: ["当前未绑定会话。请先 /u 绑定会话（或 /new 准备新会话）。", "Bind with /u or prepare a session with /new first."],
  unsupportedEffort: ["{hid} 暂不支持按会话切换推理强度（当前支持 cc / codex）。", "{hid} does not support changing effort per session. Use cc or codex."],
  effortValue: [
    "当前会话推理强度（{hid}）：{value}\n用法：/effort low | medium | high | default",
    "Reasoning effort for this {hid} session: {value}\nUsage: /effort low | medium | high | default",
  ],
  effortReset: ["已恢复当前 {hid} 会话推理强度为默认。", "Restored the default reasoning effort for this {hid} session."],
  effortUsage: ["可选强度：low（低）/ medium（中）/ high（高）/ default（默认）。", "Choose low, medium, high or default."],
  effortSet: [
    "已为当前 {hid} 会话设置推理强度：{val}（仅影响本会话，不改全局配置；/effort default 可恢复）。",
    "Reasoning effort for this {hid} session: {val}. Global settings are unchanged. Use /effort default to reset.",
  ],
  clearBadWorkspace: [
    "找不到工作区「{workspace}」，请绑定会话后发 /handoff clear 或传入有效工作区名。",
    "Workspace “{workspace}” not found. Bind a session or send /handoff clear <workspace>.",
  ],
  clearDenied: ["工作区不在允许的白名单根目录内，拒绝清理。", "Cannot remove a rule outside the allowed workspaces."],
  clearNeedsWorkspace: ["当前没有绑定会话，也未指定工作区。用法：/handoff clear [工作区名]", "No session or workspace selected. Use /handoff clear <workspace>."],
  clearFailed: ["⚠ 清理失败：{error}", "⚠ Could not remove the rule. {error}"],
  noRule: ["工作区 {workspace} 下目前没有远程交接规则文件。", "No remote handoff rule in {workspace}."],
  cleared: [
    "已移除工作区同步规则：{path}\n（备份镜像仍保留在 data/handoffs/，按需查看）",
    "Removed workspace sync rule: {path}\nBackups are still available in data/handoffs/.",
  ],
  unlinkNeedsId: ["当前没有绑定会话，也未指定会话 ID。用法：/handoff unlink [会话ID]", "No session selected. Use /handoff unlink <session ID>."],
  noPair: ["未找到与 {id} 关联的持久兄弟配对。", "No paired session found for {id}."],
  unlinked: [
    "已解除持久兄弟配对（桌面 {desktop} ↔ 分支 {engine} {id}）。\n（不会删除任何会话，仅停止双向自动同步）",
    "Unlinked desktop session {desktop} and branch {engine} {id}.\nAutomatic sync has stopped. Both sessions remain in history.",
  ],
  noTranscript: ["⚠ 暂时读不到当前会话转录：{error}", "⚠ Cannot read the current transcript. {error}"],
  noTurns: ["当前会话还没有可导出的对话轮次。", "This session has no messages to export."],
  exported: [
    "已导出交接记录（{engine} · {workspace} · {id}，共 {count} 条，{size}）",
    "Handoff exported ({engine} · {workspace} · {id}, {count} messages, {size})",
  ],
  paired: [
    "· 持久兄弟配对：桌面 {desktop} ↔ 本分支（已同步桌面水位线：{count} 条，/handoff unlink 可解除）",
    "· Desktop {desktop} ↔ this branch ({count} desktop messages synced). Use /handoff unlink to stop syncing.",
  ],
  rulePath: ["· 工作区自动感知规则：{path}", "· Workspace rule: {path}"],
  excluded: ["· Git 隔离：已写入 .git/info/exclude（git status 零脏改动）", "· Git excludes the rule through .git/info/exclude."],
  resumeDesktop: [
    "· 回到桌面版原会话直接继续聊即可自动感知；消化完后发 /handoff clear 可移除",
    "· Continue in the original desktop session. Use /handoff clear to remove the rule after reading it.",
  ],
  noRuleWritten: [
    "· 未写入工作区规则（当前工作区不在 allowedRoots 白名单或为前台目录）",
    "· No rule written. This is the dispatcher directory or outside the allowed roots.",
  ],
  backup: ["· 镜像备份：{path}", "· Backup: {path}"],
  noHistory: [
    "目前没有已生成的交接记录。\n先绑定会话后发 /handoff 导出，或通过分支接力自动生成。",
    "No handoffs yet.\nBind a session and send /handoff to export, or start a branch handoff.",
  ],
  history: ["最近的远程交接记录（data/handoffs）", "Recent handoffs (data/handoffs)"],
  clearHint: ["清理工作区同步规则：/handoff clear [工作区名]", "Remove a workspace rule with /handoff clear [workspace]."],

  // Status, notebook and delivery
  recentActivity: [" · 最近：{activity}", "  · Latest: {activity}"],
  running: ["正在跑：{label}（{secs}s{act}）{queue}", "Running: {label} ({secs}s{act}){queue}"],
  idle: ["状态：空闲", "Status: idle"],
  memory: ["内存 {mem}", "Memory {mem}"],
  power: ["电源 {power}", "Power {power}"],
  host: ["本机：{info}", "PC: {info}"],
  disks: ["磁盘：{disks}", "Disks: {disks}"],
  processes: ["占用前三：{processes}", "Top memory users: {processes}"],
  nothingRunning: ["没有在跑的任务。", "No tasks running."],
  stopped: ["⏹ 已中止：{label}{queue}", "⏹ Stopped {label}{queue}"],
  noLast: ["没有上一轮输出。", "No previous output."],
  noSend: ["当前通道暂不支持发送文件，请直接用 /last 查看文本。", "This channel cannot send files. Use /last to view the text."],
  sentLast: ["已将上一轮全文以文件发送（{name}）。", "Sent the full reply as {name}."],
  sendLastFailed: ["⚠ 发送文件失败：{error}", "⚠ Could not send the file. {error}"],
  commandsOnly: ["当前为纯指令模式（已关闭前台总台），可在启动器中重新开启。", "Command-only mode is on. Enable the dispatcher in the launcher."],
  notebook: ["本子", "Notebook"],
  about: ["关于你（只读，手动编辑 data/profile.md）：{profile}", "About you (edit data/profile.md on your PC): {profile}"],
  preferences: ["偏好：{prefs}", "Preferences: {prefs}"],
  doing: ["在做：{doing}", "In progress: {doing}"],
  todos: ["待办：", "To do"],
  noTodos: ["待办：（空）", "To do (empty)"],
  doneCount: ["已完成：{count} 条", "Completed: {count}"],
  noInbox: ["没有绑定会话，不知道清哪儿。", "Bind a session first to choose which inbox to clear."],
  inboxCleared: ["已清空 {cwd} 下的 .relay-inbox。", "Cleared .relay-inbox in {cwd}."],
  inboxFailed: ["清理失败：{error}", "Could not clear the inbox. {error}"],
  pendingNew: ["待新建：{hid} · {cwd}", "Next session: {hid} · {cwd}"],
  noBinding: ["没有绑定。", "No session bound."],
  directUsage: ["用法：/{engine} <序号> <要说的话>，或先 /h {id} 看列表。", "Use /{engine} <number> <message> or list sessions with /h {id}."],
  showListFirst: ["先 /h {hid} 看列表。", "List sessions with /h {hid} first."],
  readOnlyDirect: [
    "⚠ 这条是 Antigravity 桌面版只读记录（{id}），不支持直接发消息写入。\n",
    "⚠ Antigravity Desktop session {id} is read-only. Direct messages are unavailable.\n",
  ],
  directHandoff: ["请对前台总台发起分支接力（新开 agy / cc 会话带入上下文）。", "Ask the dispatcher to start a new agy or cc branch with this context."],
  starting: ["新会话还在开，开好后会自动接着发。", "The session is starting. Your message will follow automatically."],
  notStarted: ["新会话还没开出来，这条没发出去。", "The session did not start. Your message was not sent."],
  noSession: [
    "还没绑定会话。先 /h 看列表、/u 序号绑定；或 /new 新开一个。",
    "No session bound. Use /h to list sessions, /u <number> to bind, or /new to start one.",
  ],
  homeDisabled: [
    "当前为纯指令模式（已关闭前台总台），用 /u 0 可解绑当前会话；如需启用前台请在启动器打开开关。",
    "Command-only mode is on. Use /u 0 to unbind or enable the dispatcher in the launcher.",
  ],
  alreadyHome: ["本来就在前台。", "You’re already at the dispatcher."],
  backFrom: ["回来了。刚才是 {engine} · {cwd} · {id}。", "Back at the dispatcher. Previous session: {engine} · {cwd} · {id}."],
  back: ["回来了。", "Back at the dispatcher."],
  saveFailed: ["附件没存下来：{error}", "Could not save the attachment. {error}"],
  unknownDispatcher: ["⚠ 未知前台引擎：{hid}", "⚠ Unknown dispatcher engine: {hid}"],
  dispatcherDisabled: [
    "⚠ 前台引擎 {hid} 未启用（请在启动器或 config.json 启用 {hid}，或把前台切回 cc）。",
    "⚠ {hid} is disabled. Enable it in the launcher or config.json, or switch to cc.",
  ],
  groupDenied: ["⚠ agy 前台仅限本人私聊使用，不支持群聊。", "⚠ The agy dispatcher is available in personal DMs only."],
  dispatcherFailed: ["⚠ 前台出错：{error}", "⚠ Dispatcher error: {error}"],
  dispatcherEmpty: ["⚠ 前台没有输出{detail}\n{tail}", "⚠ No dispatcher output{detail}\n{tail}"],
  dshUnable: ["⚠ 这个 dsh 会话接不了：{reason}\n", "⚠ DSH cannot resume this session. {reason}\n"],
  dshNew: ["· /new {cwd} 开个新会话干活\n", "· Start a session with /new {cwd}\n"],
  dshAlternative: ["· 或者改用 cc", "· Or switch to cc"],
  attachmentFailed: ["⚠ 附件保存失败：{error}", "⚠ Could not save the attachment. {error}"],
  taskError: ["⚠ 出错：{error}", "⚠ Error: {error}"],
  incompatibleHint: [
    "\n（这条旧 CC 会话含 DeepSeek 接口不兼容的 tool_definition 历史块，无法续接；请换一条或用 /new 开新会话）",
    "\n(This older CC session contains tool_definition entries that the DeepSeek API cannot read. Choose another session or use /new.)",
  ],
  incompatible: [
    "旧 CC 会话含不兼容的 tool_definition 历史块，无法续接（请换一条或开新会话）",
    "This CC session contains incompatible tool_definition entries. Switch sessions or start a new one.",
  ],
  bindingChanged: ["（期间绑定已变，本次结果未写回）", "(The binding changed during the task. This result did not replace it.)"],
  registered: ["已登记到分组：{title}", "Added to group: {title}"],
  forkChanged: ["（期间绑定已变，副本未写回）", "(The binding changed during the task. The copy was not bound.)"],
  forkBound: ["已切到副本：{id}", "Now using copy {id}."],
  delta: ["已自动同步桌面端新增 {count} 条进展", "Synced {count} new desktop messages."],
  sentLong: [
    "{preview}\n\n（完整回复共 {count} 字，已自动发为 {file}；也可发 /last 查看全文）",
    "{preview}\n\nThe full reply ({count} characters) was sent as {file}. Use /last to read it again.",
  ],
  fullReply: ["\n全文：/last（或 /last file 以文件发送）", "\nFull reply: /last or /last file for an attachment."],
  activityLine: ["\n· 最近：{activity}", "\n· Latest: {activity}"],
  notBound: ["当前没有绑定。先 /h 看列表。", "No session bound. Use /h to list sessions."],
  chosenModel: ["模型={model}", "model={model}"],
  chosenEffort: ["强度={effort}", "effort={effort}"],
  binding: ["绑定：{engine} · {cwd} · {id}{extraStr}\n「{title}」", "Bound to {engine} · {cwd} · {id}{extraStr}\n“{title}”"],
  foreground: ["正在电脑上跑", "running on this PC"],
  idleBg: ["还挂在电脑后台（已空闲）", "idle in the background"],
  busyLead: ["⚠ {id} {what}，CC 不允许 resume 后台会话。\n", "⚠ Session {id} is {what}. CC cannot resume a background session.\n"],
  busyStop: [
    "推荐：/stopbg   停掉后台会话，然后直接发消息（一条线，不产生副本，会话不会丢）\n",
    "Use /stopbg to stop the background run and resume the same session with its history intact.\n",
  ],
  busyFork: ["备选：/fork     用副本接着聊，原会话不动（之后两条线各写各的）\n", "Use /fork to continue in a separate copy.\n"],
  busyManual: ["也可以自己在电脑上执行：claude stop {agentId}", "Or run this on your PC: claude stop {agentId}"],

  // Transfer and file confirmation cards
  continueSync: [
    "请确认已同步桌面端最新增量进展，简述当前状态并继续。",
    "Confirm that the latest desktop messages synced, briefly summarize the current status, and continue.",
  ],
  continueBranch: [
    "请确认已接手上述源会话上下文，简述当前进度与下一步计划，并按要求继续。",
    "Acknowledge the handoff, briefly describe progress and the next step, then continue as requested.",
  ],
  desktopTag: [" [桌面版·只读]", " [Desktop · read-only]"],
  noDelta: ["原会话暂无新增对话，直接复用已有分支继续", "No new desktop messages. Continue in the existing branch."],
  fullDelta: ["新增 {count} 条对话（约 {chars} 字 · 完整增量同步）", "{count} new messages (about {chars} characters, full text)"],
  summaryDelta: ["新增 {count} 条对话（约 {chars} 字 · 摘要增量同步）", "{count} new messages (about {chars} characters, summarized)"],
  syncTitle: ["【兄弟会话增量同步确认】", "[Confirm branch sync]"],
  sourceSession: ["源会话：{engine} · {title}{tag}", "Source: {engine} · {title}{tag}"],
  reuseBranch: ["复用分支：{engine} · {id} · {cwd}{risk}", "Resume: {engine} · {id} · {cwd}{risk}"],
  syncContent: ["同步内容：{summary}", "Update: {summary}"],
  instruction: ["本次指令：「{note}」", "Instruction: “{note}”"],
  syncAttachments: [
    "附带附件：{files}（确认后复制到工作区 .relay-inbox）",
    "Attachments: {files} (copied to the workspace .relay-inbox after confirmation)",
  ],
  confirmSync: [
    "确认后立即执行本次代发指令并自动绑定该分支（仅切换继续聊无需确认，直接绑定即可）。回复「确认转述」执行，回复「取消」或其他内容取消。",
    "Reply “confirm” to run the instruction and bind this branch. Reply “cancel” or send any other message to cancel. You can bind directly to continue chatting without running this instruction.",
  ],
  resumed: ["已复用分支会话 {engine} · {id}{delta}。", "Resumed branch {engine} · {id}{delta}."],
  ruleRefreshed: ["· 工作区同步规则已更新：{path}", "· Updated workspace rule: {path}"],
  directContext: ["完整上下文直传", "full context"],
  checkpoint: ["官方摘要 + 最近 {count} 条原文", "official summary plus the last {count} messages verbatim"],
  summary: ["历史摘要 + 最近 {count} 条原文", "history summary plus the last {count} messages verbatim"],
  sameWorkspace: ["（同工作区 · 双向自动同步）", " (same workspace · automatic two-way sync)"],
  oneOff: ["（同工作区 · 一次性接力）", " (same workspace · one-time handoff)"],
  separate: ["（独立工作区分支）", " (separate workspace)"],
  defaultWorkspace: ["（默认工作区）", " (default workspace)"],
  branchTitle: ["【分支接力确认】", "[Confirm branch handoff]"],
  newTarget: ["目标：{engine} 新开分支 · {cwd}{tag}{risk}", "Target: new {engine} branch · {cwd}{tag}{risk}"],
  context: ["上下文：{count} 条（约 {chars} 字 · {mode}）", "Context: {count} messages (about {chars} characters · {mode})"],
  switchHint: ["（切换为 {target}；同引擎可用 {previous}）", " (switching to {target} from {previous})"],
  replaceHint: ["（重开替换）", " (replacing the existing branch)"],
  replacePair: [
    "⚠ 替换原配对：当前已配对 {engine} · {id}{hint}，确认后新分支将接管同步（旧分支保留在历史中）。",
    "⚠ Current pairing: {engine} · {id}{hint}. If you confirm, the new branch takes over sync. The previous branch stays in history.",
  ],
  artifacts: ["关联文档：附带 {count} 份源会话产物路径", "Linked documents: {count} file paths from the source session"],
  branchAttachments: [
    "附带附件：{files}（确认后复制到新会话 .relay-inbox）",
    "Attachments: {files} (copied to the new session’s .relay-inbox after confirmation)",
  ],
  syncInfo: [
    "同步说明：确认后自动绑定新分支，并在工作区写入只读同步规则（已自动忽略，不影响 Git），回到桌面原会话即可感知远程进度。",
    "On confirmation, YuanRelay binds the new branch and writes a read-only sync rule in the workspace. Git ignores the rule. Resume the original desktop chat to pick up remote progress.",
  ],
  oneOffInfo: [
    "说明：确认后自动绑定新分支并备份上下文至 data/handoffs/（不写入工作区同步规则，不建立双生配对）。",
    "On confirmation, YuanRelay binds the new branch and backs up context in data/handoffs/. No workspace rule or persistent pairing is created.",
  ],
  separateInfo: [
    "说明：独立分支模式，仅备份上下文至 data/handoffs/，不影响原会话。",
    "This independent branch backs up context in data/handoffs/ and leaves the original session unchanged.",
  ],
  defaultInfo: [
    "说明：未匹配到原工作区，将在默认目录新建分支并备份上下文至 data/handoffs/。",
    "The original workspace was not found. The new branch will use the default workspace and back up context in data/handoffs/.",
  ],
  confirmBranch: [
    "回复「确认转述」立即启动并绑定，回复「取消」或其他内容取消。",
    "Reply “confirm” to start and bind the branch. Reply “cancel” or send any other message to cancel.",
  ],
  pairedReady: ["已新开并绑定分支会话，桌面双向同步已就绪：", "New branch bound. Two-way desktop sync is ready."],
  branchReady: ["已新开并绑定新会话：", "New session created and bound."],
  ruleCreated: ["· 工作区同步规则：{path}{ignored}", "· Workspace rule: {path}{ignored}"],
  syncNext: [
    "· 回到桌面原会话继续对话即可感知远程进度；下次出门续接本分支将自动带入桌面新增内容",
    "· Return to the original desktop chat to pick up remote progress. Next time you resume this branch, it will include new desktop messages.",
  ],
  contextBackup: ["· 上下文备份：{path}", "· Context backup: {path}"],
  defaultNote: ["接着这个讨论继续", "Continue this discussion."],
  transferTitle: ["【转述确认】", "[Confirm transfer]"],
  source: ["源：{engine} · {title}", "Source: {engine} · {title}"],
  target: ["目标：{engine} · {title}{risk}", "Target: {engine} · {title}{risk}"],
  recap: ["前情提要：", "Recap:"],
  outgoing: ["将发送给目标：", "Instruction for the target:"],
  sourceTools: ["源操作轨迹：{tools}", "Source activity: {tools}"],
  transferAttachments: [
    "附带附件：{files}（确认后复制到目标会话 .relay-inbox）",
    "Attachments: {files} (copied to the target session’s .relay-inbox after confirmation)",
  ],
  preview: ["源回答摘要：{preview}{suffix}", "Source reply preview: {preview}{suffix}"],
  earlier: [
    "（附带前文 {count} 条节选 + 最近一轮问答，回答全文最多 3000 字；完整内容请在源会话查看）",
    "The transfer includes {count} earlier excerpts and the latest exchange. The answer is capped at 3,000 characters. Open the source session for the full answer.",
  ],
  latest: [
    "（源回答全文最多 3000 字及对应上一句提问会作为背景一起发送；完整内容请在源会话查看）",
    "The transfer includes the previous question and up to 3,000 characters of the answer. Open the source session for the full answer.",
  ],
  confirmTransfer: [
    "目标会立刻开跑。回「确认转述」执行，回「取消」或其他内容取消。",
    "Reply “confirm” to start the target session immediately. Reply “cancel” or send any other message to cancel.",
  ],
  sendTitle: ["【发送文件确认】", "[Confirm file send]"],
  sendPath: ["文件：{path}（{size}）", "File: {path} ({size})"],
  sendAs: ["方式：{mode}", "Send as: {mode}"],
  confirmSend: [
    "回复「确认」或「确认发送」立即发送，回复「取消」或其他内容取消。",
    "Reply “confirm” to send now. Reply “cancel” or send any other message to cancel.",
  ],

  // Shared labels
  quote: ["「{text}」", "“{text}”"],
  exitDetail: ["（退出码 {code}）", " (exit code {code})"],

  // Control responses
  windowsError: ["解析窗口列表失败：{error}", "Cannot parse window list: {error}"],
  attachmentsLimit: ["单次转述最多附带 5 个附件", "Attach up to five files per transfer."],
  missingAttachment: ["转述附件不存在：{path}", "Transfer attachment not found: {path}"],
  inaccessibleAttachment: ["转述附件无法访问：{error}", "Cannot access the transfer attachment: {error}"],
  invalidAttachment: ["转述附件不是普通文件：{path}", "Not a regular file: {path}"],
  largeAttachment: ["转述附件超过大小上限（>{limit} MB）：{file}", "Attachment exceeds {limit} MB: {file}"],
  privateAttachment: ["拒绝传递敏感配置文件或凭据：{file}", "Cannot transfer sensitive settings or credentials: {file}"],
  unlistedAttachment: ["转述附件不在允许目录或白名单工作区内：{path}", "Attachment outside the allowed folders: {path}"],
  missingRoots: ["未配置 dispatch.allowedRoots 工作区白名单", "Set dispatch.allowedRoots before searching for files."],
  unlistedWorkspace: ["工作区「{name}」不在允许的目录白名单内", "Workspace “{name}” is outside the allowed folders."],
  ambiguous: ["会话 id 前缀不唯一", "The session ID prefix matches multiple sessions."],
  engineDisabled: ["{engine} 未启用", "{engine} is disabled."],
  readOnlyBind: [
    "桌面原会话未获当前私聊授权，或无法核实项目。请在启动器「管理桌面增强」核对。未经用户明确选择，不要改用分支。",
    "The private chat lacks desktop access or the project could not be verified. Check Manage desktop access. Only switch to a branch if explicitly requested.",
  ],
  sameSession: ["源和目标是同一条", "The source and target are the same session."],
  noSender: ["对方还没在这个进程里说过话，无法回传", "Send a message on this channel after starting Relay to enable replies."],
  ambiguousSource: ["来源 id 前缀不唯一", "The source ID prefix matches multiple sessions."],
  missingSource: ["来源会话不存在", "Source session not found."],
  selfSource: ["来源不能是前台自己", "The dispatcher cannot be the source."],
  missingTargetDir: ["找不到目标工作区：{path}", "Target workspace not found: {path}"],
  deniedTargetDir: ["目标工作区不在允许的白名单根目录下", "Target workspace is outside the allowed roots."],
  noSourceTurns: ["源会话没有可接力的对话记录", "The source session has no messages to hand off."],
  pendingSync: [
    "已发现同向存活持久兄弟并发送增量同步确认卡片。用户回「确认转述」后才执行；在那之前不要声称已同步。",
    "A branch sync request is pending. Wait for “confirm” before running it. Do not report success yet.",
  ],
  pendingBranch: [
    "已给用户发分支接力确认卡片。用户回「确认转述」后才新开分支会话并自动绑定；在那之前不要声称已接力。",
    "A branch request is pending. Wait for “confirm” before starting it. Do not report success yet.",
  ],
  ambiguousTarget: ["目标 id 前缀不唯一", "The target ID prefix matches multiple sessions."],
  missingTarget: ["目标会话不存在", "Target session not found."],
  readOnlyTarget: [
    "目标是桌面版只读会话，禁止直接写入；请改用 toId=\"new\" 拉起分支接力，或选择 CLI 会话作为目标。",
    "This desktop session is read-only. Set toId=\"new\" to create a branch or choose a CLI session.",
  ],
  selfTarget: ["目标不能是前台自己", "The dispatcher cannot be the target."],
  noSourceAnswer: ["那条没有可转述的回答", "The source session has no reply to transfer."],
  pendingTransfer: ["已给用户发确认卡片。用户回「确认转述」后才执行；在那之前不要声称已经转述。", "Waiting for “confirm”. The transfer has not started."],
  badScreen: [
    "不支持的截图模式：{mode}（可选 all/primary/active/window/monitor/list）",
    "Unknown capture mode: {mode}. Choose all, primary, active, window, monitor or list.",
  ],
  noWindows: ["枚举窗口失败", "Cannot list windows."],
  titleNeeded: ["mode=window 时必须提供 window 窗口标题关键字", "Specify a window title keyword for window mode."],
  noImage: ["这条通道还不能发图（对方需要先发一条消息）", "This channel cannot send images yet. Send a message here first."],
  captureFailed: ["截屏失败（锁屏时截不到）", "Capture failed. Check whether the screen is locked."],
  captureSendFailed: ["截屏已生成但通道发送失败：{error}", "The screenshot could not be sent. {error}"],
  noFile: ["这条通道还不能发文件（对方需要先发一条消息）", "This channel cannot send files yet. Send a message here first."],
  invalidFileName: ["filename 不能包含路径分隔符或 ..", "The filename cannot include path separators or .."],
  blockedType: ["不允许生成并发送可执行文件类型（{ext}）", "Cannot create and send executable files ({ext})."],
  textLimit: ["文本内容超过上限（>{limit} MB）", "Text exceeds {limit} MB."],
  textSendError: ["文件已生成但 QQ 上传失败：{error}", "File created, but the upload failed. {error}"],
  fileMissing: ["文件不存在：{path}", "File not found: {path}"],
  fileInaccessible: ["文件无法访问：{error}", "Cannot access file: {error}"],
  notFile: ["目标不是普通文件", "The target must be a regular file."],
  fileLimit: ["文件超过发送上限（>{limit} MB）", "File exceeds the {limit} MB limit."],
  sensitive: ["拒绝发送敏感配置或凭据文件", "Cannot send sensitive settings or credentials."],
  channelError: ["通道发送失败：{error}", "Delivery failed. {error}"],
  outsideRoot: ["文件路径不在允许发送的安全目录或工作区白名单内", "File outside the folders allowed for sending."],
  noConfirmation: ["对方还没在这个进程里说过话，无法发送确认卡片", "Send a message on this channel first to enable confirmations."],
  pendingFile: ["已给用户发文件发送确认卡片。用户回「确认」或「确认发送」后才上传；在那之前不要声称已发送。", "Waiting for “confirm”. The file has not been sent."],

  // Delivery
  truncated: ["\n…（已截断，共 {count} 字）", "\n…(truncated, {count} characters in total)"],

  // Balance and quota
  balanceDisabled: ["余额查询未启用", "Balance checks are disabled."],
  keyRead: ["无法读取或解析 settings.json", "Cannot read or parse settings.json."],
  keyMissing: ["未配置有效的 ANTHROPIC_AUTH_TOKEN", "No valid ANTHROPIC_AUTH_TOKEN is configured."],
  balanceSkipped: ["已跳过 DeepSeek 余额查询。{reason}", "DeepSeek balance check skipped. {reason}"],
  balanceProvider: ["settings.json 中的 ANTHROPIC_BASE_URL 未明确指向 DeepSeek 官方服务。", "ANTHROPIC_BASE_URL in settings.json does not identify the official DeepSeek service."],
  balanceEndpoint: ["仅支持 DeepSeek 官方余额接口。", "Only the official DeepSeek balance endpoint is supported."],
  balanceNetwork: ["无法连接 DeepSeek 官方余额接口。", "Could not reach the DeepSeek balance endpoint."],
  agyOff: ["agy 未启用", "agy is disabled."],
  agyStart: ["无法拉起 agy：{error}", "Cannot start agy. {error}"],
  usageTimeout: ["agy usage 查询超时（55s），请检查代理或网络", "agy usage timed out after 55 seconds. Check your network or proxy."],
  login: ["agy CLI 尚未登录或登录态已过期，请在终端运行一次 agy 登录后重试", "Sign in to the agy CLI in a terminal, then try again."],
  usageExit: ["agy usage 退出码 {code}", "agy usage exited with code {code}."],
  usageInvalid: ["agy usage 未返回可解析的额度信息", "agy usage did not return a readable quota."],
  credit: ["DeepSeek 余额：{total} {currency}（赠送 {granted} / 充值 {paid}）", "DeepSeek balance: {total} {currency} (granted {granted} / paid {paid})"],
  creditError: ["DeepSeek 余额：查询失败（{error}）", "DeepSeek balance unavailable: {error}"],
  quota: ["Antigravity 额度：", "Antigravity quota"],
  fiveHours: ["5h 剩 {value}{reset}", "5h remaining: {value}{reset}"],
  weekly: ["周剩 {value}{reset}", "Weekly remaining: {value}{reset}"],
  quotaGroup: ["- {group}：{details}", "- {group}: {details}"],
  quotaError: ["Antigravity 额度：{error}", "Antigravity quota unavailable: {error}"],
  unavailable: ["查不到余额或额度：{error}", "No balance or quota available: {error}"],

  // System notices
  voice_ack: ["已收到，正在处理…", "Working on it…"],
  voice_ackAlt: ["已转发给会话，正在执行…", "Sent to the session. Running…"],
  voice_progress: ["仍在执行中（已耗时 {t}）。", "Still working ({t} elapsed)."],
  voice_queueFull: ["当前排队已满（最多 {max} 条），请稍后再发。", "The queue is full (limit: {max}). Try again later."],
  voice_aborted: ["已停止当前任务。", "Task stopped."],
  voice_failed: [
    "执行出错（退出码 {code}），可发 /last 查看输出或检查本地日志。",
    "Task failed (exit code {code}). Use /last for the output or check the local log.",
  ],
  voice_autoUnbind: ["已超过 {span} 无交互，已自动解绑 {was} 并返回前台。", "After {span} of inactivity, {was} was unbound. Back at the dispatcher."],
  voice_backHome: ["已返回前台（上一个会话：{was}）。", "Back at the dispatcher (previous session: {was})."],
  voice_contextFull: [
    "当前前台会话已达 {mb} MB，建议发 /换页 开启新会话（记忆本子不受影响）。",
    "The dispatcher session is now {mb} MB. Use /reset to start a fresh chat and keep your notebook.",
  ],
  voice_pageReset: ["已为前台开启新会话，记忆本子保持不变。", "New dispatcher chat started. Your notebook is unchanged."],
  voice_lowBalance: [
    "API 余额仅剩 {total} 元（低于提醒阈值 {limit}），请注意及时充值。",
    "API balance is down to CNY {total}, below the CNY {limit} alert threshold. Please top up.",
  ],
  voice_attached: ["已收到附件，请说明处理要求。", "Attachment received. What would you like me to do with it?"],
  voice_connLost: ["消息通道连接已断开，请检查协议端或网络状态。", "Channel disconnected. Check your messaging client or network."],
  voice_busyBg: [
    "该会话正在电脑后台运行，直接续接会产生冲突。",
    "This session is already running in the background on your PC. Resuming it would cause a conflict.",
  ],
  voice_notAdoptable: ["该 dsh 会话暂不可直接续接：{reason}。", "Cannot resume this DSH session directly. {reason}"],

  // Control responses
  pathDenied: ["路径不在允许的工作区根里", "This path is outside the allowed workspace roots."],
};
