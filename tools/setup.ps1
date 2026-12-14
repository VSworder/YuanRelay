<#
.SYNOPSIS
  First-run setup for YuanRelay: detect local agents, ask two questions, write config.json.

.DESCRIPTION
  Nothing proprietary is bundled except node.exe. Everything else is discovered:
  Claude Code CLI (required), DSH, Antigravity, and a listening OneBot endpoint.
  Balance checks require an explicit DeepSeek provider in Claude Code settings.
  No personal data (memory, sessions, tokens) is shipped; this script creates empty ones.
#>
[CmdletBinding()]
param([switch]$Check, [switch]$Force)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$Home_ = [Environment]::GetFolderPath('UserProfile')
$CcHome = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $Home_ '.claude' }
$DshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $Home_ '.dsh' }
$CodexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $Home_ '.codex' }
$OpenCodeData = if ($env:XDG_DATA_HOME) { Join-Path $env:XDG_DATA_HOME 'opencode' } else { Join-Path $Home_ '.local\share\opencode' }
$DefaultWorkspace = Join-Path $Root 'workspaces\default'

function Find-Exe([string]$Name, [string[]]$Extra) {
  $c = Get-Command $Name -ErrorAction SilentlyContinue
  if ($c -and $c.Source) { return $c.Source }
  foreach ($p in $Extra) { if ($p -and (Test-Path $p)) { return (Resolve-Path $p).Path } }
  return $null
}
function New-Token([int]$Bytes = 16) {
  $b = New-Object byte[] $Bytes
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  ($b | ForEach-Object { $_.ToString('x2') }) -join ''
}

$node = Join-Path $Root 'node.exe'
if (-not (Test-Path $node)) { $node = Find-Exe 'node' @() }
$claude = Find-Exe 'claude' @(
  (Join-Path $Home_ '.local\bin\claude.exe'),
  (Join-Path $env:APPDATA 'npm\claude.cmd')
)
$agy = Find-Exe 'agy' @((Join-Path $env:LOCALAPPDATA 'agy\bin\agy.exe'))
$codex = Find-Exe 'codex' @(
  (Join-Path $env:APPDATA 'npm\codex.cmd'),
  (Join-Path $Home_ '.local\bin\codex.exe')
)
$opencode = Find-Exe 'opencode' @(
  (Join-Path $env:APPDATA 'npm\opencode.cmd'),
  (Join-Path $Home_ '.local\bin\opencode.exe')
)
$opencodeDb = Join-Path $OpenCodeData 'opencode.db'
if ($opencode) {
  try {
    $pOut = (& $opencode db path 2>$null | Select-Object -Last 1)
    if ($pOut -and $pOut.Trim().EndsWith('.db')) { $opencodeDb = $pOut.Trim() }
  } catch {}
}

# npm 安装的 claude 是 .cmd/.ps1 垫片，无 shell 的 spawn 起不来；解析出 cli.js 改走 node
$claudeCmd = $claude
$claudeArgs = @()
if ($claude -and ($claude -match '\.(cmd|bat|ps1)$')) {
  $cli = $null
  try {
    $txt = Get-Content $claude -Raw -ErrorAction SilentlyContinue
    $m = [regex]::Match($txt, '([A-Za-z]:\\[^"\r\n]*?cli\.js)')
    if ($m.Success -and (Test-Path $m.Groups[1].Value)) { $cli = $m.Groups[1].Value }
  } catch {}
  if (-not $cli) {
    $cand = Join-Path $env:APPDATA 'npm\node_modules\@anthropic-ai\claude-code\cli.js'
    if (Test-Path $cand) { $cli = (Resolve-Path $cand).Path }
  }
  if ($cli -and $node) { $claudeCmd = $node; $claudeArgs = @($cli) }
}

$dshBin = $null
try {
  $npmRoot = (& npm root -g 2>$null | Select-Object -First 1)
  if ($npmRoot) {
    $cand = Join-Path $npmRoot '@deepseek-ai\dsh\lib\bin.js'
    if (Test-Path $cand) { $dshBin = (Resolve-Path $cand).Path }
  }
} catch {}
if (-not $dshBin) {
  $cand = Join-Path $env:APPDATA 'npm\node_modules\@deepseek-ai\dsh\lib\bin.js'
  if (Test-Path $cand) { $dshBin = (Resolve-Path $cand).Path }
}

$onebotPort = 3001
$onebotUp = $false
try {
  $onebotUp = (Test-NetConnection -ComputerName '127.0.0.1' -Port $onebotPort -InformationLevel Quiet -WarningAction SilentlyContinue)
} catch {}

$ccSettings = Join-Path $CcHome 'settings.json'
$hasDeepSeek = $false
if (Test-Path -LiteralPath $ccSettings) {
  try {
    $profileEnv = (Get-Content -LiteralPath $ccSettings -Raw -Encoding UTF8 | ConvertFrom-Json).env
    $hasDeepSeek = ($profileEnv.ANTHROPIC_BASE_URL -is [string]) -and
      ($profileEnv.ANTHROPIC_BASE_URL.Trim() -match '^https://api\.deepseek\.com(?::443)?(?:/anthropic)?/?$') -and
      ($profileEnv.ANTHROPIC_AUTH_TOKEN -is [string]) -and
      ($profileEnv.ANTHROPIC_AUTH_TOKEN -match '^\S+\z')
  } catch {
    Write-Warning 'Cannot parse Claude Code settings. Skipping DeepSeek balance detection.'
  }
}

Write-Host ''
Write-Host 'YuanRelay setup' -ForegroundColor Cyan
Write-Host ('  install dir : ' + $Root)
Write-Host ('  node        : ' + ($(if ($node) { $node } else { 'MISSING' })))
Write-Host ('  claude      : ' + ($(if ($claude) { $claude } else { 'not found (optional if using other engines)' })))
Write-Host ('  dsh         : ' + ($(if ($dshBin) { $dshBin } else { 'not found (optional)' })))
Write-Host ('  agy         : ' + ($(if ($agy) { $agy } else { 'not found (optional)' })))
Write-Host ('  codex       : ' + ($(if ($codex) { $codex + ' (beta)' } else { 'not found (optional, beta)' })))
Write-Host ('  opencode    : ' + ($(if ($opencode) { $opencode } else { 'not found (optional)' })))
Write-Host ('  onebot      : ' + ($(if ($onebotUp) { "listening on 127.0.0.1:$onebotPort" } else { 'not listening (optional)' })))
Write-Host ('  balance     : ' + ($(if ($hasDeepSeek) { 'DeepSeek configured' } else { 'DeepSeek unavailable (optional)' })))
Write-Host ''

if ($Check) { return }

if (-not $claude -and -not $dshBin -and -not $agy -and -not $codex -and -not $opencode) {
  Write-Host 'No supported AI CLI detected (claude / dsh / agy / codex / opencode). Install at least one first.' -ForegroundColor Red
  exit 1
}

$defaultHarness = if ($claude) { 'cc' } elseif ($agy) { 'agy' } elseif ($opencode) { 'opencode' } elseif ($dshBin) { 'dsh' } else { 'codex' }
$dispatchEnabled = [bool]($claude -or $agy)
$dispatchHarness = if ($claude) { 'cc' } else { 'agy' }

$configPath = Join-Path $Root 'config.json'
$existing = $null
if ((Test-Path $configPath) -and -not $Force) {
  try { $existing = Get-Content $configPath -Raw | ConvertFrom-Json } catch {}
}

$qqDefault = ''
if ($existing.onebot.allowUsers) { $qqDefault = (@($existing.onebot.allowUsers) -join ',') }
$qq = Read-Host ("Your QQ number(s), comma separated" + $(if ($qqDefault) { " [$qqDefault]" } else { '' }))
if ([string]::IsNullOrWhiteSpace($qq)) { $qq = $qqDefault }
if ([string]::IsNullOrWhiteSpace($qq)) { Write-Host 'QQ number required.' -ForegroundColor Red; exit 1 }
$qqList = @($qq -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
$urlDefault = if ($existing.onebot.url) { $existing.onebot.url } else { "ws://127.0.0.1:$onebotPort" }
$url = Read-Host "OneBot v11 WebSocket URL (Enter = $urlDefault)"
if ([string]::IsNullOrWhiteSpace($url)) { $url = $urlDefault }
$obToken = Read-Host 'OneBot access token (Enter = keep existing / generate one)'
if ([string]::IsNullOrWhiteSpace($obToken)) { $obToken = New-Token 24 }
$ctrlToken = New-Token 16

$cfg = [ordered]@{
  replyLimit        = 4000
  defaultHarness    = $defaultHarness
  runTimeoutMs      = 1800000
  maxQueue          = 3
  progressNoticeMs  = 20000
  progressRepeatMs  = 60000
  inboxTtlMs        = 600000
  autoUnbindMs      = 180000
  cc                = [ordered]@{
    enabled        = [bool]$claude
    command        = $(if ($claudeCmd) { $claudeCmd } else { 'claude' })
    commandArgs    = @($claudeArgs)
    projectsDir    = (Join-Path $CcHome 'projects')
    permissionMode = 'acceptEdits'
    allowedTools   = @('WebSearch', 'WebFetch', 'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)')
    disallowedTools = @('Bash(rm:*)', 'Bash(rmdir:*)', 'Bash(git push:*)', 'Bash(git reset:*)', 'Bash(git clean:*)', 'PowerShell(Remove-Item:*)', 'PowerShell(rm:*)', 'PowerShell(rmdir:*)')
    defaultCwd     = $DefaultWorkspace
    extraArgs      = @()
  }
  dsh               = [ordered]@{
    enabled        = [bool]$dshBin
    nodePath       = $(if ($node) { $node } else { 'node' })
    binJs          = $(if ($dshBin) { $dshBin } else { '' })
    sessionsDir    = (Join-Path $DshHome 'sessions')
    profile        = 'headless'
    transport      = 'acp'
    acpProfile     = 'acp'
    acpPermission  = 'deny'
    defaultCwd     = $DefaultWorkspace
    registerInWorkspace = $true
    extraArgs      = @()
  }
  agy               = [ordered]@{
    enabled        = [bool]$agy
    command        = $(if ($agy) { $agy } else { 'agy' })
    includeDesktop = $true
    defaultCwd     = $DefaultWorkspace
    extraArgs      = @('--print-timeout', '30m')
  }
  codex             = [ordered]@{
    enabled        = $false
    command        = $(if ($codex) { $codex } else { 'codex' })
    commandArgs    = @()
    codexHome      = $CodexHome
    sessionsDir    = (Join-Path $CodexHome 'sessions')
    sandboxMode    = 'workspace-write'
    approvalPolicy = 'never'
    model          = ''
    defaultCwd     = $DefaultWorkspace
    extraArgs      = @()
  }
  opencode          = [ordered]@{
    enabled        = $false
    command        = $(if ($opencode) { $opencode } else { 'opencode' })
    commandArgs    = @()
    dbPath         = $opencodeDb
    model          = ''
    agent          = ''
    defaultCwd     = $DefaultWorkspace
    extraArgs      = @()
  }
  onebot            = [ordered]@{
    enabled        = $true
    url            = $url
    accessToken    = $obToken
    allowUsers     = @($qqList)
    allowGroups    = @()
  }
  dispatch          = [ordered]@{
    enabled        = $dispatchEnabled
    harness        = $dispatchHarness
    cwd            = (Join-Path $Root 'dispatch')
    charterPath    = (Join-Path $Root 'dispatch\charter.md')
    controlPort    = 3101
    controlToken   = $ctrlToken
    dailyEnabled   = $true
    dailyAt        = '22:30'
    tidyEnabled    = $true
    tidyDay        = 0
    tidyAt         = '21:00'
    tickMs         = 60000
    maxContextMB   = 5
    effort         = 'high'
    transferConfirmMs = 120000
    allowedRoots   = @()
  }
  balance           = [ordered]@{
    enabled        = $hasDeepSeek
    settingsPath   = $ccSettings
    endpoint       = 'https://api.deepseek.com/user/balance'
    lowThreshold   = 20
  }
}

if (Test-Path $configPath) { Copy-Item $configPath ($configPath + '.bak') -Force }
if ($existing) {
  Write-Host 'config.json exists: merging (hand edits and tokens kept, .bak written).' -ForegroundColor Yellow
  if ($existing.onebot) {
    if ($existing.onebot.accessToken) { $cfg.onebot.accessToken = $existing.onebot.accessToken }
    if ($null -ne $existing.onebot.allowGroups) { $cfg.onebot.allowGroups = @($existing.onebot.allowGroups) }
    if ($null -ne $existing.onebot.enabled) { $cfg.onebot.enabled = $existing.onebot.enabled }
  }
  if ($existing.dispatch) {
    foreach ($k in @('enabled','controlToken','allowedRoots','dailyEnabled','dailyAt','tidyEnabled','tidyDay','tidyAt','tickMs','maxContextMB','transferConfirmMs','harness','model','agyMode','effort','cwd','charterPath','controlPort')) {
      $v = $existing.dispatch.$k
      if ($null -ne $v) { $cfg.dispatch[$k] = $v }
    }
  }
  foreach ($h in @('cc','dsh','agy','codex','opencode')) {
    $src = $existing.$h
    if ($src) {
      foreach ($k in @('extraArgs','enabled','defaultCwd','acpPermission','registerInWorkspace','allowedTools','disallowedTools','permissionMode','includeDesktop','codexHome','sessionsDir','sandboxMode','approvalPolicy','model','dbPath','agent','env')) {
        $v = $src.$k
        if ($null -ne $v) { $cfg[$h][$k] = $v }
      }
    }
  }
  if ($existing.balance) {
    foreach ($k in @('enabled','settingsPath','endpoint','lowThreshold')) {
      $v = $existing.balance.$k
      if ($null -ne $v) { $cfg.balance[$k] = $v }
    }
  }
}

$json = $cfg | ConvertTo-Json -Depth 10
[System.IO.File]::WriteAllText($configPath, $json, (New-Object System.Text.UTF8Encoding($false)))
New-Item -ItemType Directory -Force (Join-Path $Root 'data') | Out-Null
New-Item -ItemType Directory -Force (Join-Path $Root 'dispatch') | Out-Null
New-Item -ItemType Directory -Force $DefaultWorkspace | Out-Null

Write-Host ''
Write-Host 'config.json written.' -ForegroundColor Green
Write-Host ('  cc.command   : ' + $claudeCmd + $(if ($claudeArgs.Count) { ' ' + ($claudeArgs -join ' ') } else { '' }))
Write-Host ('  dsh.enabled  : ' + [bool]$dshBin)
Write-Host ('  agy.enabled  : ' + [bool]$agy)
Write-Host ('  onebot       : ' + $url)
Write-Host ''
Write-Host 'Next: double-click YuanRelay.exe (recommended) or run start.bat.'
