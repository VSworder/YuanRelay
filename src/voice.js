// 系统提示模板层（中性清晰、零延迟）。
// 模型层的通知（失败转述、每日回访）另走 dispatcher。

const POOLS = {
  ack: ['已收到，正在处理…', '已转发给会话，正在执行…'],
  progress: ['仍在执行中（已耗时 {t}）。'],
  queueFull: ['当前排队已满（最多 {max} 条），请稍后再发。'],
  aborted: ['已停止当前任务。'],
  failed: ['执行出错（退出码 {code}），可发 /last 查看输出或检查本地日志。'],
  autoUnbind: ['已超过 {span} 无交互，已自动解绑 {was} 并返回前台。'],
  backHome: ['已返回前台（上一个会话：{was}）。'],
  contextFull: ['当前前台会话已达 {mb} MB，建议发 /换页 开启新会话（记忆本子不受影响）。'],
  pageReset: ['已为前台开启新会话，记忆本子保持不变。'],
  lowBalance: ['API 余额仅剩 {total} 元（低于提醒阈值 {limit}），请注意及时充值。'],
  attached: ['已收到附件，请说明处理要求。'],
  connLost: ['消息通道连接已断开，请检查协议端或网络状态。'],
  busyBg: ['该会话正在电脑后台运行，直接续接会产生冲突。'],
  notAdoptable: ['该 dsh 会话暂不可直接续接：{reason}。'],
};

const lastPick = new Map();

export function say(kind, vars = {}) {
  const pool = POOLS[kind];
  if (!pool || !pool.length) return '';
  let i = Math.floor(Math.random() * pool.length);
  if (pool.length > 1 && i === lastPick.get(kind)) i = (i + 1) % pool.length;
  lastPick.set(kind, i);
  return pool[i].replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ''));
}

export function fmtDur(sec) {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `${m} 分 ${r} 秒` : `${m} 分钟`;
}
