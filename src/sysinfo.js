// 系统健康快照（纯只读）：内存、CPU、磁盘剩余、电池/插电、Top 3 高内存进程。失败自动降级，绝不阻塞主流程。
import os from 'node:os';
import { spawn } from 'node:child_process';

let healthCache = { at: 0, data: null };

function fmtGB(bytes) {
  return `${(bytes / 1073741824).toFixed(1)}G`;
}

function fmtMB(bytes) {
  const mb = Math.round(bytes / 1048576);
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)}G` : `${mb}M`;
}

function runPsHealth() {
  const script = [
    '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;',
    '$b=Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1;',
    '$pw=""; if($b){ $pw = $(if($b.BatteryStatus -eq 2){"插电 "}else{"电池 "}) + "$($b.EstimatedChargeRemaining)%" };',
    '$cpu=(Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Measure-Object -Property LoadPercentage -Average).Average;',
    '$disks=@(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" -ErrorAction SilentlyContinue | ForEach-Object { @{ name=$_.DeviceID; free=[int64]$_.FreeSpace; size=[int64]$_.Size } });',
    '$procs=@(Get-Process -ErrorAction SilentlyContinue | Sort-Object WorkingSet64 -Descending | Select-Object -First 3 | ForEach-Object { @{ name=$_.ProcessName; mem=[int64]$_.WorkingSet64 } });',
    '@{ power=$pw; cpu=$cpu; disks=$disks; procs=$procs } | ConvertTo-Json -Depth 4 -Compress',
  ].join(' ');

  return new Promise((resolve) => {
    const child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let out = '';
    const t = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      resolve(null);
    }, 6000);
    child.stdout.on('data', (b) => (out += b));
    child.on('close', () => {
      clearTimeout(t);
      try {
        resolve(JSON.parse(out.trim()));
      } catch {
        resolve(null);
      }
    });
    child.on('error', () => {
      clearTimeout(t);
      resolve(null);
    });
  });
}

export async function systemHealth(force = false) {
  if (!force && healthCache.data && Date.now() - healthCache.at < 30000) return healthCache.data;
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = Math.max(0, totalMem - freeMem);
  const memPct = totalMem ? Math.round((usedMem / totalMem) * 100) : 0;
  const memText = `${fmtGB(usedMem)}/${fmtGB(totalMem)} (${memPct}%)`;

  const ps = await runPsHealth();
  const cpuPct = ps && typeof ps.cpu === 'number' && Number.isFinite(ps.cpu) ? Math.round(ps.cpu) : null;
  const power = ps && typeof ps.power === 'string' ? ps.power.trim() : '';
  const rawDisks = ps && Array.isArray(ps.disks) ? ps.disks : ps?.disks ? [ps.disks] : [];
  const disks = rawDisks
    .filter((d) => d && d.name && d.size > 0)
    .map((d) => `${d.name} ${fmtGB(d.free)}剩`);
  const rawProcs = ps && Array.isArray(ps.procs) ? ps.procs : ps?.procs ? [ps.procs] : [];
  const topProcs = rawProcs
    .filter((p) => p && p.name && p.mem > 0)
    .slice(0, 3)
    .map((p) => `${p.name} ${fmtMB(p.mem)}`);

  const data = {
    mem: memText,
    memPct,
    cpu: cpuPct !== null ? `${cpuPct}%` : '',
    disks,
    power,
    topProcs,
  };
  healthCache = { at: Date.now(), data };
  return data;
}

/** 保持向后兼容的电源字符串查询 */
export async function powerInfo() {
  const h = await systemHealth();
  return h.power || '';
}
