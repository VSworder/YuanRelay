using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using Microsoft.Win32;

namespace ProjectYuanTray
{
    internal enum CheckStatus
    {
        Ok,
        Warn,
        Error,
        Disabled
    }

    internal sealed class CheckItem
    {
        public string Key { get; set; }
        public string Name { get; set; }
        public bool Required { get; set; }
        public CheckStatus Status { get; set; }
        public string Source { get; set; }
        public string ResolvedPath { get; set; }
        public string Detail { get; set; }
        public bool CanBrowse { get; set; }
        public bool CanToggle { get; set; }
        public bool Enabled { get; set; }
    }

    internal sealed class CheckReport
    {
        public List<CheckItem> Items { get; private set; }
        public string EffectiveNodePath { get; set; }
        public string EffectiveNapCatDir { get; set; }
        public string EffectiveSnowLumaDir { get; set; }
        public bool PortListening { get; set; }
        public bool HasStaleRelayPid { get; set; }
        public int StaleRelayPid { get; set; }
        public int LiveRelayPid { get; set; }
        public bool CanStartAll { get; set; }
        public string BlockReason { get; set; }

        public CheckReport()
        {
            Items = new List<CheckItem>();
        }
    }

    internal static class DependencyChecker
    {
        public static Task<CheckReport> RunAllAsync(LauncherStore store, LauncherSettings settings, RelayConfigSnapshot cfg)
        {
            return Task.Run(() => RunAllSync(store, settings, cfg));
        }

        private static CheckReport RunAllSync(LauncherStore store, LauncherSettings settings, RelayConfigSnapshot cfg)
        {
            var report = new CheckReport();

            // 1. Project files
            var projItem = CheckProject(store, cfg);
            report.Items.Add(projItem);

            // 2. Node.js
            bool nodeHasZstd;
            var nodeItem = CheckNode(store, settings, cfg, out nodeHasZstd);
            report.EffectiveNodePath = nodeItem.ResolvedPath;
            report.Items.Add(nodeItem);

            // 3. Claude Code CLI (required)
            var ccItem = CheckClaude(cfg, report.EffectiveNodePath);
            report.Items.Add(ccItem);

            // 4. Config & whitelist & stale pid
            var cfgItem = CheckConfigAndLock(store, cfg, report);
            report.Items.Add(cfgItem);

            // 5. Protocol (NapCat / SnowLuma / Custom WS)
            var protoItem = CheckProtocol(store, settings, cfg, report);
            report.Items.Add(protoItem);

            // 6. Optional: DSH
            var dshItem = CheckDsh(cfg, nodeHasZstd);
            report.Items.Add(dshItem);

            // 7. Optional: AGY
            var agyItem = CheckAgy(cfg);
            report.Items.Add(agyItem);

            // 8. Optional: Codex CLI
            var codexItem = CheckCodex(cfg);
            report.Items.Add(codexItem);

            // 9. Optional: OpenCode CLI
            var opencodeItem = CheckOpenCode(cfg);
            report.Items.Add(opencodeItem);

            // 10. Optional: Balance API Key
            var balItem = CheckBalanceKey(cfg);
            report.Items.Add(balItem);

            // Compute readiness
            var blockers = new List<string>();
            foreach (var it in report.Items)
            {
                if (it.Required && it.Status == CheckStatus.Error)
                {
                    blockers.Add(it.Name);
                }
            }
            // 纯指令模式（关闭小渊）：五家引擎任一启用且非 Error 即放行；若五家都没就绪则提示
            if (cfg != null && cfg.Exists && !cfg.DispatchEnabled)
            {
                bool anyHarnessReady =
                    (ccItem.Enabled && ccItem.Status != CheckStatus.Error && ccItem.Status != CheckStatus.Disabled) ||
                    (dshItem.Enabled && dshItem.Status != CheckStatus.Error && dshItem.Status != CheckStatus.Disabled) ||
                    (agyItem.Enabled && agyItem.Status != CheckStatus.Error && agyItem.Status != CheckStatus.Disabled) ||
                    (codexItem.Enabled && codexItem.Status != CheckStatus.Error && codexItem.Status != CheckStatus.Disabled) ||
                    (opencodeItem.Enabled && opencodeItem.Status != CheckStatus.Error && opencodeItem.Status != CheckStatus.Disabled);
                if (!anyHarnessReady)
                {
                    blockers.Add("纯指令模式至少需启用并就绪 1 个引擎（cc / dsh / agy / codex / opencode）");
                }
            }
            report.CanStartAll = (blockers.Count == 0);
            report.BlockReason = blockers.Count > 0
                ? "未就绪必需项：" + string.Join("、", blockers.ToArray())
                : ((cfg != null && !cfg.DispatchEnabled)
                    ? "纯指令模式必需项已就绪，可以一键启动"
                    : "全部必需项已就绪，可以一键启动");

            return report;
        }

        private static CheckItem CheckProject(LauncherStore store, RelayConfigSnapshot cfg)
        {
            var item = new CheckItem
            {
                Key = "project",
                Name = "项目核心文件",
                Required = true,
                CanBrowse = false,
                Enabled = true,
                Source = "启动器目录",
                ResolvedPath = store.RootDir
            };

            string indexJs = Path.Combine(store.RootDir, "src", "index.js");
            string charter = (cfg != null && !string.IsNullOrWhiteSpace(cfg.DispatchCharterPath))
                ? cfg.DispatchCharterPath
                : Path.Combine(store.RootDir, "dispatch", "charter.md");

            if (!File.Exists(indexJs))
            {
                item.Status = CheckStatus.Error;
                item.Detail = "缺少 src\\index.js（请将 EXE 放在 YuanRelay 根目录）";
            }
            else if (cfg != null && cfg.DispatchEnabled && !File.Exists(charter))
            {
                item.Status = CheckStatus.Warn;
                item.Detail = "src\\index.js 正常，但缺少前台章程：" + charter;
            }
            else
            {
                item.Status = CheckStatus.Ok;
                item.Detail = "根目录完整（" + store.RootDir + "）";
            }
            return item;
        }

        private static CheckItem CheckNode(LauncherStore store, LauncherSettings settings, RelayConfigSnapshot cfg, out bool hasZstd)
        {
            hasZstd = false;
            var item = new CheckItem
            {
                Key = "node",
                Name = "Node.js 运行时",
                Required = true,
                CanBrowse = true,
                Enabled = true
            };

            string nodePath = null;
            string source = "";

            if (!string.IsNullOrWhiteSpace(settings.NodePath) && File.Exists(settings.NodePath))
            {
                nodePath = Path.GetFullPath(settings.NodePath);
                source = "手动指定";
            }
            else
            {
                string bundled = Path.Combine(store.RootDir, "node.exe");
                if (File.Exists(bundled))
                {
                    nodePath = bundled;
                    source = "项目自带";
                }
                else
                {
                    string inPath = FindInPath("node.exe");
                    if (!string.IsNullOrEmpty(inPath))
                    {
                        nodePath = inPath;
                        source = "PATH";
                    }
                    else
                    {
                        string[] cands = new string[]
                        {
                            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"),
                            CombineEnv("NVM_SYMLINK", "node.exe")
                        };
                        foreach (string c in cands)
                        {
                            if (!string.IsNullOrEmpty(c) && File.Exists(c))
                            {
                                nodePath = c;
                                source = "标准安装目录";
                                break;
                            }
                        }
                    }
                }
            }

            if (string.IsNullOrEmpty(nodePath))
            {
                item.Status = CheckStatus.Error;
                item.Source = "未找到";
                item.ResolvedPath = "";
                item.Detail = "未找到 node.exe，请安装 Node.js (>=22) 或点「指定路径…」";
                return item;
            }

            item.ResolvedPath = nodePath;
            item.Source = source;

            string probeOut, probeErr;
            int exitCode;
            bool ok = RunQuickCommand(
                nodePath,
                "-e \"process.stdout.write(process.version + '|' + (typeof WebSocket) + '|' + (typeof require('node:zlib').zstdDecompressSync))\"",
                3500,
                out exitCode,
                out probeOut,
                out probeErr
            );

            if (!ok || exitCode != 0 || string.IsNullOrWhiteSpace(probeOut))
            {
                item.Status = CheckStatus.Error;
                item.Detail = string.Format("[{0}] 无法执行（{1}）", source, string.IsNullOrWhiteSpace(probeErr) ? "超时或异常" : FirstLine(probeErr));
                return item;
            }

            string[] parts = probeOut.Trim().Split('|');
            string ver = parts.Length > 0 ? parts[0] : "?";
            bool hasWs = parts.Length > 1 && parts[1] == "function";
            hasZstd = parts.Length > 2 && parts[2] == "function";

            if (!hasWs)
            {
                item.Status = CheckStatus.Error;
                item.Detail = string.Format("{0} [{1}] 缺少内置 WebSocket（需要 Node >= 22）| {2}", ver, source, nodePath);
            }
            else if (!hasZstd && cfg != null && cfg.DshEnabled)
            {
                item.Status = CheckStatus.Warn;
                item.Detail = string.Format("{0} [{1}] WebSocket✓，缺少 zstd（DSH 读会话需要 Node >= 22.15）| {2}", ver, source, nodePath);
            }
            else
            {
                item.Status = CheckStatus.Ok;
                item.Detail = string.Format("{0} [{1}] WebSocket✓ zstd{2} | {3}", ver, source, hasZstd ? "✓" : "✗", nodePath);
            }
            return item;
        }

        private static CheckItem CheckClaude(RelayConfigSnapshot cfg, string effectiveNodePath)
        {
            bool dispatchOn = cfg == null || cfg.DispatchEnabled;
            bool isDispatchCc = dispatchOn && (cfg == null || !string.Equals(cfg.DispatchHarness, "agy", StringComparison.OrdinalIgnoreCase));
            bool ccEnabled = cfg == null || cfg.CcEnabled;
            var item = new CheckItem
            {
                Key = "claude",
                Name = isDispatchCc ? "Claude Code CLI (前台必需)" : "Claude Code CLI (可选)",
                Required = isDispatchCc,
                CanBrowse = true,
                CanToggle = !isDispatchCc,
                Enabled = ccEnabled
            };

            if (!isDispatchCc && !ccEnabled)
            {
                item.Status = CheckStatus.Disabled;
                item.Source = "未启用";
                item.ResolvedPath = "";
                item.Detail = dispatchOn ? "当前前台引擎为 agy，cc 未启用" : "纯指令模式下未启用 cc（可按需启用）";
                return item;
            }

            string cmd = null;
            List<string> args = new List<string>();
            string source = "";

            if (cfg != null && cfg.Exists && !string.IsNullOrWhiteSpace(cfg.CcCommand))
            {
                string resolved = ResolveCommandPath(cfg.CcCommand);
                if (!string.IsNullOrEmpty(resolved))
                {
                    cmd = resolved;
                    args = new List<string>(cfg.CcCommandArgs ?? new List<string>());
                    source = "config.json";
                }
            }

            if (string.IsNullOrEmpty(cmd))
            {
                string found = FindClaudeOnMachine(out source);
                if (!string.IsNullOrEmpty(found))
                {
                    string err;
                    string resolvedCmd;
                    List<string> resolvedArgs;
                    if (ResolveClaudeSelection(found, effectiveNodePath, out resolvedCmd, out resolvedArgs, out err))
                    {
                        cmd = resolvedCmd;
                        args = resolvedArgs;
                    }
                    else
                    {
                        cmd = found;
                    }
                }
            }

            if (string.IsNullOrEmpty(cmd))
            {
                item.Status = isDispatchCc ? CheckStatus.Error : CheckStatus.Warn;
                item.Source = "未找到";
                item.ResolvedPath = "";
                item.Detail = isDispatchCc
                    ? "未找到 Claude Code CLI（当前前台必需）；请安装/指定路径，或在总览页切前台到 agy / 关闭前台改用纯 / 指令模式"
                    : "已启用 cc 但未找到可执行文件，请停用或点「指定路径…」";
                return item;
            }

            // Detect .cmd/.bat/.ps1 shim trap in config.json
            bool isShim = Regex.IsMatch(cmd, @"\.(cmd|bat|ps1)$", RegexOptions.IgnoreCase);
            string displayPath = args.Count > 0 ? (cmd + " " + string.Join(" ", args.ToArray())) : cmd;
            item.ResolvedPath = cmd;
            item.Source = source;

            if (isShim)
            {
                item.Status = CheckStatus.Warn;
                item.Detail = string.Format("[{0}] 指向垫片 {1}（建议点「指定路径…」自动转为 node + cli.js）", source, cmd);
                return item;
            }

            // Verify executable + --version
            string verArgs = (args.Count > 0 ? QuoteArgs(args) + " " : "") + "--version";
            string outStr, errStr;
            int code;
            bool ran = RunQuickCommand(cmd, verArgs, 4000, out code, out outStr, out errStr);
            if (!ran || code != 0)
            {
                item.Status = CheckStatus.Error;
                item.Detail = string.Format("[{0}] 执行 --version 失败：{1} | {2}", source, FirstLine(string.IsNullOrWhiteSpace(errStr) ? outStr : errStr), displayPath);
                return item;
            }

            string version = FirstLine(outStr);
            bool projectsOk = cfg == null || string.IsNullOrWhiteSpace(cfg.CcProjectsDir) || Directory.Exists(cfg.CcProjectsDir);
            if (!projectsOk)
            {
                item.Status = CheckStatus.Warn;
                item.Detail = string.Format("{0} [{1}]，但 projectsDir 不存在（{2}）", version, source, cfg.CcProjectsDir);
            }
            else
            {
                item.Status = CheckStatus.Ok;
                item.Detail = string.Format("{0} [{1}] | {2}", version, source, displayPath);
            }
            return item;
        }

        private static CheckItem CheckConfigAndLock(LauncherStore store, RelayConfigSnapshot cfg, CheckReport report)
        {
            var item = new CheckItem
            {
                Key = "config",
                Name = "配置与白名单",
                Required = true,
                CanBrowse = false,
                Enabled = true,
                Source = "config.json",
                ResolvedPath = store.ConfigPath
            };

            // Inspect data/relay.pid for stale lock or live instance
            if (File.Exists(store.RelayPidPath))
            {
                try
                {
                    int pid;
                    if (int.TryParse(File.ReadAllText(store.RelayPidPath, Encoding.UTF8).Trim(), out pid) && pid > 0)
                    {
                        if (IsLiveNodeProcess(pid))
                        {
                            report.LiveRelayPid = pid;
                        }
                        else
                        {
                            report.HasStaleRelayPid = true;
                            report.StaleRelayPid = pid;
                        }
                    }
                }
                catch { }
            }

            if (cfg == null || !cfg.Exists)
            {
                item.Status = CheckStatus.Error;
                item.Detail = "缺少 config.json，请先点击「运行初始化向导 (setup.ps1)」";
                return item;
            }
            if (!string.IsNullOrEmpty(cfg.ParseError))
            {
                item.Status = CheckStatus.Error;
                item.Detail = "config.json JSON 语法错误：" + cfg.ParseError;
                return item;
            }

            int userCount = cfg.OneBotAllowUsers.Count;
            int groupCount = cfg.OneBotAllowGroups.Count;

            if (cfg.OneBotEnabled && userCount == 0 && groupCount == 0)
            {
                item.Status = CheckStatus.Error;
                item.Detail = "onebot.allowUsers / allowGroups 为空，所有 QQ 消息会被拒绝（请点上方「打开 config.json」填入 QQ 号或运行初始化向导）";
                return item;
            }

            var notes = new List<string>();
            if (cfg.OneBotEnabled)
            {
                notes.Add(string.Format("QQ(OneBot) 白名单 {0} 用户/{1} 群", userCount, groupCount));
            }
            if (cfg.TelegramEnabled)
            {
                notes.Add(string.Format("Telegram {0}", string.IsNullOrWhiteSpace(cfg.TelegramBotToken) ? "缺 Token" : ("白名单 " + cfg.TelegramAllowUsers.Count)));
            }
            if (cfg.DiscordEnabled)
            {
                notes.Add(string.Format("Discord {0}", string.IsNullOrWhiteSpace(cfg.DiscordBotToken) ? "缺 Token" : ("白名单 " + cfg.DiscordAllowUsers.Count)));
            }
            if (cfg.FeishuEnabled)
            {
                notes.Add(string.Format("飞书 {0}", (string.IsNullOrWhiteSpace(cfg.FeishuAppId) || string.IsNullOrWhiteSpace(cfg.FeishuAppSecret)) ? "缺凭证" : ("白名单 " + cfg.FeishuAllowUsers.Count)));
            }
            if (notes.Count == 0)
            {
                notes.Add("未启用外部消息通道（仅控制台）");
            }
            notes.Add(string.Format("控制面 :{0}", cfg.ControlPort));
            if (report.HasStaleRelayPid)
            {
                notes.Add(string.Format("检测到残留锁 relay.pid={0}（可一键清理）", report.StaleRelayPid));
                item.Status = CheckStatus.Warn;
            }
            else if (report.LiveRelayPid > 0)
            {
                notes.Add(string.Format("Relay 已在运行 pid={0}", report.LiveRelayPid));
                item.Status = CheckStatus.Ok;
            }
            else
            {
                item.Status = CheckStatus.Ok;
            }

            item.Detail = string.Join(" · ", notes.ToArray());
            return item;
        }

        private static CheckItem CheckProtocol(LauncherStore store, LauncherSettings settings, RelayConfigSnapshot cfg, CheckReport report)
        {
            string preset = (settings.ProtocolPreset ?? "napcat").ToLowerInvariant();
            string wsUrl = !string.IsNullOrWhiteSpace(settings.WsUrl)
                ? settings.WsUrl
                : (cfg != null ? cfg.OneBotUrl : "ws://127.0.0.1:3001");

            bool onebotOn = (cfg == null || cfg.OneBotEnabled);
            var item = new CheckItem
            {
                Key = "protocol",
                Required = onebotOn,
                CanBrowse = true,
                Enabled = true
            };

            if (!onebotOn)
            {
                var otherCh = new List<string>();
                if (cfg.TelegramEnabled) otherCh.Add("Telegram");
                if (cfg.DiscordEnabled) otherCh.Add("Discord");
                if (cfg.FeishuEnabled) otherCh.Add("飞书");
                if (otherCh.Count > 0)
                {
                    item.Name = "消息通道（免 NapCat）";
                    item.Status = CheckStatus.Ok;
                    item.Source = "直连长连接";
                    item.ResolvedPath = "";
                    item.Detail = "QQ(OneBot) 已关闭，已启用：" + string.Join(" / ", otherCh.ToArray()) + "（无需 NapCat，可直接一键启动）";
                }
                else
                {
                    item.Name = "消息通道 (OneBot / 多通道)";
                    item.Status = CheckStatus.Warn;
                    item.Source = "未启用";
                    item.ResolvedPath = "";
                    item.Detail = "未启用任何外部通道（仅控制台）；可在「协议端设置」启用 QQ / Telegram / Discord / 飞书";
                }
                return item;
            }

            string host, pq, urlErr;
            int port;
            if (!RelayClient.ParseWsEndpoint(wsUrl, out host, out port, out pq, out urlErr))
            {
                item.Name = "协议端 (OneBot WS)";
                item.Status = CheckStatus.Error;
                item.Source = preset;
                item.Detail = urlErr;
                return item;
            }

            bool portOpen = RelayClient.ProbeTcpPortAsync(host, port, 800).Result;
            report.PortListening = portOpen;

            if (preset == "napcat")
            {
                item.Name = "协议端 · NapCat";
                string dir, src;
                FindNapCatDir(store, settings, out dir, out src);
                report.EffectiveNapCatDir = dir;
                item.Source = src;
                item.ResolvedPath = dir ?? "";

                string exe = null, args = null, err = null;
                bool valid = !string.IsNullOrEmpty(dir) && ValidateNapCatDir(dir, out exe, out args, out err);

                if (portOpen)
                {
                    item.Status = CheckStatus.Ok;
                    item.Detail = string.Format("端口 {0}:{1} 已在监听（将直接接管）{2}", host, port, valid ? (" | 目录：" + dir) : "");
                }
                else if (valid)
                {
                    item.Status = CheckStatus.Ok;
                    item.Detail = string.Format("[{0}] 入口就绪，{1}:{2} 待启动 | {3}", src, host, port, dir);
                }
                else
                {
                    item.Status = CheckStatus.Error;
                    item.Detail = string.Format("未找到有效 NapCat 目录（{0}），请点「指定路径…」或切到「协议端设置」配置自定义 OneBot WS", string.IsNullOrEmpty(dir) ? "未检测到 NapCat" : err);
                }
            }
            else if (preset == "snowluma")
            {
                item.Name = "协议端 · SnowLuma";
                string dir, src;
                FindSnowLumaDir(settings, out dir, out src);
                report.EffectiveSnowLumaDir = dir;
                item.Source = src;
                item.ResolvedPath = dir ?? "";

                string exe = null, err = null;
                bool valid = !string.IsNullOrEmpty(dir) && ValidateSnowLumaDir(dir, out exe, out err);

                if (portOpen)
                {
                    item.Status = CheckStatus.Ok;
                    item.Detail = string.Format("端口 {0}:{1} 已监听（可立即启动 Relay）{2}", host, port, valid ? (" | " + dir) : "");
                }
                else
                {
                    item.Status = CheckStatus.Warn;
                    item.Detail = string.Format("端口 {0}:{1} 未监听（请先登录 QQ 并用 SnowLuma 注入）{2}", host, port, valid ? (" | 目录：" + dir) : " | 目录未指定");
                }
            }
            else
            {
                item.Name = "协议端 · 自定义 WS";
                bool managed = string.Equals(settings.CustomLaunchMode, "managed", StringComparison.OrdinalIgnoreCase);
                item.Source = managed ? "自定义托管" : "自定义外置";
                item.ResolvedPath = managed ? (settings.CustomExePath ?? "") : wsUrl;

                if (portOpen)
                {
                    item.Status = CheckStatus.Ok;
                    item.Detail = string.Format("端口 {0}:{1} 已监听（将直接连接）", host, port);
                }
                else if (managed)
                {
                    if (!string.IsNullOrWhiteSpace(settings.CustomExePath) && File.Exists(settings.CustomExePath))
                    {
                        item.Status = CheckStatus.Ok;
                        item.Detail = string.Format("托管程序就绪，{0}:{1} 待启动 | {2}", host, port, settings.CustomExePath);
                    }
                    else
                    {
                        item.Status = CheckStatus.Error;
                        item.Detail = "已选托管启动，但未指定有效程序路径";
                    }
                }
                else
                {
                    item.Status = CheckStatus.Warn;
                    item.Detail = string.Format("端口 {0}:{1} 未监听（外置模式：请先启动你的 OneBot WS 软件）", host, port);
                }
            }

            return item;
        }

        private static CheckItem CheckDsh(RelayConfigSnapshot cfg, bool nodeHasZstd)
        {
            bool enabled = cfg != null && cfg.DshEnabled;
            var item = new CheckItem
            {
                Key = "dsh",
                Name = "DSH (可选)",
                Required = false,
                CanBrowse = true,
                CanToggle = true,
                Enabled = enabled
            };

            string binJs = null;
            string source = "";
            if (cfg != null && !string.IsNullOrWhiteSpace(cfg.DshBinJs) && File.Exists(cfg.DshBinJs))
            {
                binJs = cfg.DshBinJs;
                source = "config.json";
            }
            else
            {
                binJs = FindDshBinJs(out source);
            }

            item.ResolvedPath = binJs ?? "";
            item.Source = string.IsNullOrEmpty(source) ? "未检测到" : source;

            if (!enabled)
            {
                item.Status = CheckStatus.Disabled;
                item.Detail = string.IsNullOrEmpty(binJs)
                    ? "未启用（本机未检测到）"
                    : string.Format("未启用（已检测到 [{0}]：{1}）", source, binJs);
                return item;
            }

            if (string.IsNullOrEmpty(binJs))
            {
                item.Status = CheckStatus.Warn;
                item.Detail = "已在 config.json 启用，但未找到 @deepseek-ai\\dsh\\lib\\bin.js";
            }
            else if (!nodeHasZstd)
            {
                item.Status = CheckStatus.Warn;
                item.Detail = string.Format("已启用 [{0}]，但当前 Node 缺少 zstd 解压 | {1}", source, binJs);
            }
            else
            {
                string sessNote = (cfg != null && !string.IsNullOrWhiteSpace(cfg.DshSessionsDir) && !Directory.Exists(cfg.DshSessionsDir))
                    ? "（sessionsDir 尚无会话）"
                    : "";
                item.Status = CheckStatus.Ok;
                item.Detail = string.Format("已启用 ({0}) [{1}]{2} | {3}", cfg != null ? cfg.DshTransport : "acp", source, sessNote, binJs);
            }
            return item;
        }

        private static CheckItem CheckAgy(RelayConfigSnapshot cfg)
        {
            bool isDispatchAgy = cfg != null && cfg.DispatchEnabled && string.Equals(cfg.DispatchHarness, "agy", StringComparison.OrdinalIgnoreCase);
            bool enabled = cfg != null && cfg.AgyEnabled;
            var item = new CheckItem
            {
                Key = "agy",
                Name = isDispatchAgy ? "Antigravity CLI (前台必需)" : "Antigravity CLI (可选)",
                Required = isDispatchAgy,
                CanBrowse = true,
                CanToggle = !isDispatchAgy,
                Enabled = enabled
            };

            string exe = null;
            string source = "";
            if (cfg != null && !string.IsNullOrWhiteSpace(cfg.AgyCommand))
            {
                string r = ResolveCommandPath(cfg.AgyCommand);
                if (!string.IsNullOrEmpty(r))
                {
                    exe = r;
                    source = "config.json";
                }
            }
            if (string.IsNullOrEmpty(exe))
            {
                exe = FindInPath("agy.exe");
                if (!string.IsNullOrEmpty(exe)) source = "PATH";
            }
            if (string.IsNullOrEmpty(exe))
            {
                string cand = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "agy", "bin", "agy.exe");
                if (File.Exists(cand))
                {
                    exe = cand;
                    source = "默认安装目录";
                }
            }

            item.ResolvedPath = exe ?? "";
            item.Source = string.IsNullOrEmpty(source) ? "未检测到" : source;

            if (!enabled)
            {
                if (isDispatchAgy)
                {
                    item.Status = CheckStatus.Error;
                    item.Detail = "前台引擎已设为 agy，但 config.json 中 agy.enabled 为 false（请点「保存引擎」自动启用）";
                    return item;
                }
                item.Status = CheckStatus.Disabled;
                item.Detail = string.IsNullOrEmpty(exe)
                    ? "未启用（本机未检测到）"
                    : string.Format("未启用（已检测到 [{0}]：{1}）", source, exe);
                return item;
            }

            if (string.IsNullOrEmpty(exe))
            {
                item.Status = isDispatchAgy ? CheckStatus.Error : CheckStatus.Warn;
                item.Detail = "已启用 agy，但未找到 agy.exe，请安装或点「指定路径…」";
                return item;
            }

            string proxyHint = DetectProxySummary();
            if (string.IsNullOrEmpty(proxyHint))
            {
                item.Status = CheckStatus.Warn;
                item.Detail = string.Format("已启用 [{0}]（未检测到代理配置，agy 可能无法联网）| {1}", source, exe);
            }
            else
            {
                item.Status = CheckStatus.Ok;
                item.Detail = string.Format("已启用 [{0}]（{1}）| {2}", source, proxyHint, exe);
            }
            return item;
        }

        private static string FindCliBinary(string configuredCmd, string[] pathNames, string[] extraPaths, out string source)
        {
            source = "";
            if (!string.IsNullOrWhiteSpace(configuredCmd))
            {
                string r = ResolveCommandPath(configuredCmd);
                if (!string.IsNullOrEmpty(r))
                {
                    source = "config.json";
                    return r;
                }
            }
            if (pathNames != null)
            {
                foreach (string name in pathNames)
                {
                    string found = FindInPath(name);
                    if (!string.IsNullOrEmpty(found))
                    {
                        source = "PATH";
                        return found;
                    }
                }
            }
            if (extraPaths != null)
            {
                foreach (string cand in extraPaths)
                {
                    if (!string.IsNullOrEmpty(cand) && File.Exists(cand))
                    {
                        source = "常见安装目录";
                        return cand;
                    }
                }
            }
            return null;
        }

        private static CheckItem CheckCodex(RelayConfigSnapshot cfg)
        {
            bool enabled = cfg != null && cfg.CodexEnabled;
            var item = new CheckItem
            {
                Key = "codex",
                Name = "Codex CLI (可选)",
                Required = false,
                CanBrowse = true,
                CanToggle = true,
                Enabled = enabled
            };

            string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            string profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string source;
            string exe = FindCliBinary(
                cfg != null ? cfg.CodexCommand : "",
                new string[] { "codex.exe", "codex.cmd" },
                new string[]
                {
                    Path.Combine(appData, "npm", "codex.cmd"),
                    Path.Combine(profile, ".local", "bin", "codex.exe")
                },
                out source
            );

            item.ResolvedPath = exe ?? "";
            item.Source = string.IsNullOrEmpty(source) ? "未检测到" : source;

            if (!enabled)
            {
                item.Status = CheckStatus.Disabled;
                item.Detail = string.IsNullOrEmpty(exe)
                    ? "未启用（本机未检测到；启用前需完成 codex login 或在 config.toml 配置 Responses API Provider）"
                    : string.Format("未启用（已检测到 [{0}]：{1}，启用前需完成 codex login 或自定义 Provider）", source, exe);
                return item;
            }
            if (string.IsNullOrEmpty(exe))
            {
                item.Status = CheckStatus.Warn;
                item.Detail = "已在 config.json 启用 codex，但未找到 codex.exe / codex.cmd，请安装或点「指定路径…」";
                return item;
            }
            item.Status = CheckStatus.Ok;
            item.Detail = string.Format("已启用 [{0}]（需完成 codex login 或配置自定义 Provider）| {1}", source, exe);
            return item;
        }

        private static CheckItem CheckOpenCode(RelayConfigSnapshot cfg)
        {
            bool enabled = cfg != null && cfg.OpenCodeEnabled;
            var item = new CheckItem
            {
                Key = "opencode",
                Name = "OpenCode CLI (可选)",
                Required = false,
                CanBrowse = true,
                CanToggle = true,
                Enabled = enabled
            };

            string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            string profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string source;
            string exe = FindCliBinary(
                cfg != null ? cfg.OpenCodeCommand : "",
                new string[] { "opencode.exe", "opencode.cmd" },
                new string[]
                {
                    Path.Combine(appData, "npm", "opencode.cmd"),
                    Path.Combine(profile, ".local", "bin", "opencode.exe")
                },
                out source
            );

            item.ResolvedPath = exe ?? "";
            item.Source = string.IsNullOrEmpty(source) ? "未检测到" : source;

            if (!enabled)
            {
                item.Status = CheckStatus.Disabled;
                item.Detail = string.IsNullOrEmpty(exe)
                    ? "未启用（本机未检测到；首次可运行 opencode providers login 或使用内置免费模型）"
                    : string.Format("未启用（已检测到 [{0}]：{1} · 支持内置免费模型或 opencode providers login）", source, exe);
                return item;
            }
            if (string.IsNullOrEmpty(exe))
            {
                item.Status = CheckStatus.Warn;
                item.Detail = "已在 config.json 启用 opencode，但未找到 opencode.exe / opencode.cmd，请安装或点「指定路径…」";
                return item;
            }
            string modelNote = (cfg != null && !string.IsNullOrWhiteSpace(cfg.OpenCodeModel))
                ? (" · 模型 " + cfg.OpenCodeModel)
                : " · 支持内置免费模型或自定义 Provider";
            item.Status = CheckStatus.Ok;
            item.Detail = string.Format("已启用 [{0}]{1} | {2}", source, modelNote, exe);
            return item;
        }

        private static CheckItem CheckBalanceKey(RelayConfigSnapshot cfg)
        {
            var item = new CheckItem
            {
                Key = "balance",
                Name = I18n.T("DeepSeek 余额查询（可选）", "DeepSeek balance (optional)"),
                Required = false,
                CanBrowse = true,
                Enabled = cfg == null || cfg.BalanceEnabled
            };

            string settingsPath = (cfg != null && !string.IsNullOrWhiteSpace(cfg.BalanceSettingsPath))
                ? cfg.BalanceSettingsPath
                : Path.Combine(GetCcHome(), "settings.json");

            item.ResolvedPath = settingsPath;
            item.Source = (cfg != null && !string.IsNullOrWhiteSpace(cfg.BalanceSettingsPath)) ? "config.json" : "默认路径";

            if (cfg != null && !cfg.BalanceEnabled)
            {
                item.Status = CheckStatus.Disabled;
                item.Detail = I18n.T("DeepSeek 余额查询已关闭", "DeepSeek balance checks are off.");
                return item;
            }

            item.Status = CheckStatus.Warn;
            if (cfg != null && cfg.BalanceEndpoint != null && cfg.BalanceEndpoint != "https://api.deepseek.com/user/balance")
            {
                item.Detail = I18n.T("仅支持 DeepSeek 官方余额接口。", "Only the official DeepSeek balance endpoint is supported.");
                return item;
            }
            if (!File.Exists(settingsPath))
            {
                item.Detail = I18n.T("未找到 settings.json，跳过 DeepSeek 余额查询。", "No settings.json found. Skipping DeepSeek balance checks.") + " | " + settingsPath;
                return item;
            }
            try
            {
                var env = JsonUtil.GetDict(JsonUtil.ReadDict(settingsPath), "env");
                string provider = JsonUtil.GetString(env, "ANTHROPIC_BASE_URL", "").Trim();
                object token;
                if (!System.Text.RegularExpressions.Regex.IsMatch(provider, @"^(?i:https://api\.deepseek\.com(?::443)?(?:/anthropic)?/?)\z", System.Text.RegularExpressions.RegexOptions.CultureInvariant))
                    item.Detail = I18n.T("服务地址未明确指向官方 DeepSeek，已跳过余额查询。", "No official DeepSeek provider configured. Skipping balance checks.");
                else if (env == null || !env.TryGetValue("ANTHROPIC_AUTH_TOKEN", out token) || !(token is string) || !System.Text.RegularExpressions.Regex.IsMatch((string)token, @"^\S+\z"))
                    item.Detail = I18n.T("未配置有效的 ANTHROPIC_AUTH_TOKEN。", "No valid ANTHROPIC_AUTH_TOKEN configured.");
                else
                {
                    item.Status = CheckStatus.Ok;
                    item.Detail = I18n.T("已检测到 DeepSeek 服务地址和令牌", "DeepSeek provider and token detected") + " | " + settingsPath;
                }
            }
            catch (Exception)
            {
                item.Detail = I18n.T("无法读取或解析 settings.json。", "Cannot read or parse settings.json.");
            }
            return item;
        }

        // ---------- Public Validators / Resolvers for Manual Selection ----------

        public static bool ResolveClaudeSelection(string selectedPath, string nodePath, out string command, out List<string> commandArgs, out string error)
        {
            command = null;
            commandArgs = new List<string>();
            error = null;

            if (string.IsNullOrWhiteSpace(selectedPath) || !File.Exists(selectedPath))
            {
                error = "文件不存在";
                return false;
            }

            string full = Path.GetFullPath(selectedPath);
            string ext = Path.GetExtension(full).ToLowerInvariant();
            if (ext == ".exe")
            {
                command = full;
                return true;
            }
            if (ext == ".js" || ext == ".mjs" || ext == ".cjs")
            {
                if (string.IsNullOrWhiteSpace(nodePath) || !File.Exists(nodePath))
                {
                    error = "选择了 JS 入口，但尚未检测到可用的 node.exe";
                    return false;
                }
                command = nodePath;
                commandArgs.Add(full);
                return true;
            }
            if (ext == ".cmd" || ext == ".bat" || ext == ".ps1")
            {
                string cliJs = ExtractJsFromShim(full, "cli.js");
                if (string.IsNullOrEmpty(cliJs))
                {
                    string fallback = Path.Combine(
                        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                        "npm", "node_modules", "@anthropic-ai", "claude-code", "cli.js"
                    );
                    if (File.Exists(fallback)) cliJs = fallback;
                }
                if (string.IsNullOrEmpty(cliJs))
                {
                    error = "无法从垫片解析底层 cli.js，请直接选择 claude.exe 或 cli.js";
                    return false;
                }
                if (string.IsNullOrWhiteSpace(nodePath) || !File.Exists(nodePath))
                {
                    error = "解析出 cli.js，但缺少可用的 node.exe";
                    return false;
                }
                command = nodePath;
                commandArgs.Add(cliJs);
                return true;
            }

            error = "请选择 claude.exe、claude.cmd 或 cli.js";
            return false;
        }

        public static bool ValidateNapCatDir(string dir, out string exePath, out string args, out string error)
        {
            exePath = null;
            args = null;
            error = null;
            if (string.IsNullOrWhiteSpace(dir) || !Directory.Exists(dir))
            {
                error = "目录不存在";
                return false;
            }
            string nodeExe = Path.Combine(dir, "node.exe");
            string indexJs = Path.Combine(dir, "index.js");
            if (File.Exists(nodeExe) && File.Exists(indexJs))
            {
                exePath = nodeExe;
                args = "\"" + indexJs + "\"";
                return true;
            }
            string mjs = Path.Combine(dir, "napcat", "napcat.mjs");
            if (File.Exists(nodeExe) && File.Exists(mjs))
            {
                exePath = nodeExe;
                args = "\"" + mjs + "\"";
                return true;
            }
            string bootExe = Path.Combine(dir, "NapCatWinBootMain.exe");
            if (File.Exists(bootExe))
            {
                exePath = bootExe;
                args = "";
                return true;
            }
            error = "目录下缺少 node.exe 与 index.js（或 napcat\\napcat.mjs）";
            return false;
        }

        public static bool ValidateSnowLumaDir(string dirOrExe, out string exePath, out string error)
        {
            exePath = null;
            error = null;
            if (string.IsNullOrWhiteSpace(dirOrExe))
            {
                error = "未指定目录";
                return false;
            }
            if (File.Exists(dirOrExe) && dirOrExe.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            {
                exePath = dirOrExe;
                return true;
            }
            if (!Directory.Exists(dirOrExe))
            {
                error = "目录不存在";
                return false;
            }
            string[] exes = Directory.GetFiles(dirOrExe, "*.exe", SearchOption.TopDirectoryOnly);
            if (exes.Length == 0)
            {
                error = "目录下未找到可执行文件 (.exe)";
                return false;
            }
            foreach (string f in exes)
            {
                if (Path.GetFileName(f).IndexOf("snowluma", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    exePath = f;
                    return true;
                }
            }
            exePath = exes[0];
            return true;
        }

        public static void FindNapCatDir(LauncherStore store, LauncherSettings settings, out string dir, out string source)
        {
            if (!string.IsNullOrWhiteSpace(settings.NapCatDir) && Directory.Exists(settings.NapCatDir))
            {
                dir = settings.NapCatDir;
                source = "已保存";
                return;
            }
            string parentDir = Path.GetDirectoryName(store.RootDir.TrimEnd('\\', '/')) ?? "";
            string[] cands = new string[]
            {
                Path.Combine(store.RootDir, "napcat"),
                string.IsNullOrEmpty(parentDir) ? "" : Path.Combine(parentDir, "NapCat"),
                @"C:\NapCat"
            };
            string[] labels = new string[] { "项目内置", "同级目录", "默认目录" };
            for (int i = 0; i < cands.Length; i++)
            {
                if (string.IsNullOrEmpty(cands[i])) continue;
                string exe, args, err;
                if (ValidateNapCatDir(cands[i], out exe, out args, out err))
                {
                    dir = cands[i];
                    source = labels[i];
                    return;
                }
            }
            dir = settings.NapCatDir ?? "";
            source = "未检测到";
        }

        public static void FindSnowLumaDir(LauncherSettings settings, out string dir, out string source)
        {
            if (!string.IsNullOrWhiteSpace(settings.SnowLumaDir) && (Directory.Exists(settings.SnowLumaDir) || File.Exists(settings.SnowLumaDir)))
            {
                dir = settings.SnowLumaDir;
                source = "已保存";
                return;
            }
            string[] cands = new string[] { @"D:\SnowLuma", @"C:\SnowLuma" };
            foreach (string c in cands)
            {
                if (Directory.Exists(c))
                {
                    dir = c;
                    source = "默认目录";
                    return;
                }
            }
            dir = settings.SnowLumaDir ?? "";
            source = "未检测到";
        }

        // ---------- Internal Lightweight Targeted Helpers (No Disk Crawling) ----------

        private static string FindClaudeOnMachine(out string source)
        {
            string p = FindInPath("claude.exe");
            if (!string.IsNullOrEmpty(p)) { source = "PATH"; return p; }
            p = FindInPath("claude.cmd");
            if (!string.IsNullOrEmpty(p)) { source = "PATH"; return p; }

            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string localExe = Path.Combine(home, ".local", "bin", "claude.exe");
            if (File.Exists(localExe)) { source = "默认安装目录"; return localExe; }

            string npmCmd = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "npm", "claude.cmd");
            if (File.Exists(npmCmd)) { source = "npm 全局目录"; return npmCmd; }

            source = "";
            return null;
        }

        private static string FindDshBinJs(out string source)
        {
            // Fast path 1: resolve dsh.cmd from PATH without spawning npm
            string dshCmd = FindInPath("dsh.cmd");
            if (!string.IsNullOrEmpty(dshCmd))
            {
                string js = ExtractJsFromShim(dshCmd, "bin.js");
                if (!string.IsNullOrEmpty(js))
                {
                    source = "PATH (dsh.cmd)";
                    return js;
                }
            }
            // Fast path 2: known global npm locations
            string appDataBin = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                "npm", "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js"
            );
            if (File.Exists(appDataBin)) { source = "npm 全局目录"; return appDataBin; }

            string nvmBin = CombineEnv("NVM_SYMLINK", @"node_modules\@deepseek-ai\dsh\lib\bin.js");
            if (!string.IsNullOrEmpty(nvmBin) && File.Exists(nvmBin)) { source = "NVM 全局目录"; return nvmBin; }

            source = "";
            return null;
        }

        private static string ExtractJsFromShim(string shimPath, string expectedFileName)
        {
            try
            {
                string text = File.ReadAllText(shimPath, Encoding.UTF8);
                string dir = Path.GetDirectoryName(shimPath) ?? "";

                // Pattern 1: "%dp0%\..." or "%~dp0\..."
                var mRel = Regex.Match(text, @"%(?:~)?dp0%[\\/]([^""\r\n]*?" + Regex.Escape(expectedFileName) + ")", RegexOptions.IgnoreCase);
                if (mRel.Success)
                {
                    string rel = mRel.Groups[1].Value.Replace('/', '\\');
                    string full = Path.GetFullPath(Path.Combine(dir, rel));
                    if (File.Exists(full)) return full;
                }

                // Pattern 2: absolute path "X:\...\cli.js"
                var mAbs = Regex.Match(text, @"([A-Za-z]:\\[^""\r\n]*?" + Regex.Escape(expectedFileName) + ")", RegexOptions.IgnoreCase);
                if (mAbs.Success && File.Exists(mAbs.Groups[1].Value))
                {
                    return mAbs.Groups[1].Value;
                }
            }
            catch { }
            return null;
        }

        private static string ResolveCommandPath(string command)
        {
            if (string.IsNullOrWhiteSpace(command)) return null;
            if (File.Exists(command)) return Path.GetFullPath(command);
            if (command.IndexOf('\\') >= 0 || command.IndexOf('/') >= 0) return null;
            string hit = FindInPath(command);
            if (!string.IsNullOrEmpty(hit)) return hit;
            if (!command.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            {
                hit = FindInPath(command + ".exe");
                if (!string.IsNullOrEmpty(hit)) return hit;
                hit = FindInPath(command + ".cmd");
                if (!string.IsNullOrEmpty(hit)) return hit;
            }
            return null;
        }

        public static string FindInPath(string fileName)
        {
            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
            string[] dirs = pathEnv.Split(new char[] { ';' }, StringSplitOptions.RemoveEmptyEntries);
            foreach (string rawDir in dirs)
            {
                try
                {
                    string dir = rawDir.Trim().Trim('"');
                    if (string.IsNullOrEmpty(dir)) continue;
                    string cand = Path.Combine(dir, fileName);
                    if (File.Exists(cand)) return cand;
                }
                catch { }
            }
            return null;
        }

        private static string GetCcHome()
        {
            string env = Environment.GetEnvironmentVariable("CLAUDE_CONFIG_DIR");
            if (!string.IsNullOrWhiteSpace(env)) return env;
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".claude");
        }

        private static string CombineEnv(string envName, string rel)
        {
            string v = Environment.GetEnvironmentVariable(envName);
            if (string.IsNullOrWhiteSpace(v)) return null;
            return Path.Combine(v, rel);
        }

        private static string DetectProxySummary()
        {
            string[] vars = new string[] { "HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy" };
            foreach (string v in vars)
            {
                string val = Environment.GetEnvironmentVariable(v);
                if (!string.IsNullOrWhiteSpace(val)) return "环境变量代理 " + val;
            }
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Internet Settings"))
                {
                    if (key != null)
                    {
                        object en = key.GetValue("ProxyEnable");
                        object srv = key.GetValue("ProxyServer");
                        if (en != null && Convert.ToInt32(en) == 1 && srv != null && !string.IsNullOrWhiteSpace(srv.ToString()))
                        {
                            return "系统代理 " + srv.ToString();
                        }
                    }
                }
            }
            catch { }
            return "";
        }

        public static bool IsLiveNodeProcess(int pid)
        {
            try
            {
                using (Process p = Process.GetProcessById(pid))
                {
                    if (p.HasExited) return false;
                    return string.Equals(p.ProcessName, "node", StringComparison.OrdinalIgnoreCase);
                }
            }
            catch
            {
                return false;
            }
        }

        private static bool RunQuickCommand(string fileName, string arguments, int timeoutMs, out int exitCode, out string stdout, out string stderr)
        {
            exitCode = -1;
            stdout = "";
            stderr = "";
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = fileName,
                    Arguments = arguments ?? "",
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    StandardOutputEncoding = Encoding.UTF8,
                    StandardErrorEncoding = Encoding.UTF8
                };
                using (var p = Process.Start(psi))
                {
                    if (p == null) return false;
                    Task<string> tOut = p.StandardOutput.ReadToEndAsync();
                    Task<string> tErr = p.StandardError.ReadToEndAsync();
                    if (!p.WaitForExit(timeoutMs))
                    {
                        try { p.Kill(); } catch { }
                        return false;
                    }
                    Task.WaitAll(new Task[] { tOut, tErr }, 1000);
                    stdout = tOut.IsCompleted ? tOut.Result : "";
                    stderr = tErr.IsCompleted ? tErr.Result : "";
                    exitCode = p.ExitCode;
                    return true;
                }
            }
            catch (Exception ex)
            {
                stderr = ex.Message;
                return false;
            }
        }

        private static string QuoteArgs(List<string> args)
        {
            var outList = new List<string>();
            foreach (string a in args)
            {
                if (a.IndexOf(' ') >= 0 && !(a.StartsWith("\"") && a.EndsWith("\"")))
                {
                    outList.Add("\"" + a + "\"");
                }
                else
                {
                    outList.Add(a);
                }
            }
            return string.Join(" ", outList.ToArray());
        }

        public static string TryReadNapCatWebUiUrl(string napCatDir)
        {
            if (string.IsNullOrWhiteSpace(napCatDir)) return "";
            try
            {
                string[] cands = new string[]
                {
                    Path.Combine(napCatDir, "napcat", "config", "webui.json"),
                    Path.Combine(napCatDir, "config", "webui.json")
                };
                foreach (string f in cands)
                {
                    if (!File.Exists(f)) continue;
                    var d = JsonUtil.ReadDict(f);
                    if (d == null) continue;
                    int port = JsonUtil.GetInt(d, "port", 6099);
                    string tok = JsonUtil.GetString(d, "token", "");
                    if (port <= 0 || port > 65535) port = 6099;
                    return string.IsNullOrEmpty(tok)
                        ? string.Format("http://127.0.0.1:{0}/webui", port)
                        : string.Format("http://127.0.0.1:{0}/webui?token={1}", port, Uri.EscapeDataString(tok));
                }
            }
            catch { }
            return "";
        }

        public static List<string> ListNapCatKnownUins(string napCatDir)
        {
            var res = new List<string>();
            if (string.IsNullOrWhiteSpace(napCatDir)) return res;
            try
            {
                string[] dirs = new string[]
                {
                    Path.Combine(napCatDir, "napcat", "config"),
                    Path.Combine(napCatDir, "config")
                };
                var seen = new HashSet<string>();
                foreach (string d in dirs)
                {
                    if (!Directory.Exists(d)) continue;
                    foreach (string f in Directory.GetFiles(d, "*.json"))
                    {
                        string name = Path.GetFileName(f);
                        Match m = Regex.Match(name, @"^(?:onebot11|napcat)_(\d{5,12})\.json$", RegexOptions.IgnoreCase);
                        if (m.Success && seen.Add(m.Groups[1].Value))
                        {
                            res.Add(m.Groups[1].Value);
                        }
                    }
                }
                res.Sort(StringComparer.Ordinal);
            }
            catch { }
            return res;
        }

        public static List<string> DiscoverCcConfiguredModels(RelayConfigSnapshot cfg, out string defaultModel)
        {
            defaultModel = "";
            var result = new List<string>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            Action<string> addModel = m =>
            {
                if (string.IsNullOrWhiteSpace(m)) return;
                string clean = m.Trim();
                if (clean.Length > 120) return;
                if (seen.Add(clean)) result.Add(clean);
            };

            var files = new List<string>();
            var fileSeen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            Action<string> addFile = p =>
            {
                if (string.IsNullOrWhiteSpace(p)) return;
                try
                {
                    string abs = Path.GetFullPath(p.Trim());
                    if (File.Exists(abs) && fileSeen.Add(abs)) files.Add(abs);
                }
                catch { }
            };

            if (cfg != null && !string.IsNullOrWhiteSpace(cfg.BalanceSettingsPath))
            {
                addFile(cfg.BalanceSettingsPath);
            }
            string envCcDir = Environment.GetEnvironmentVariable("CLAUDE_CONFIG_DIR");
            if (!string.IsNullOrWhiteSpace(envCcDir))
            {
                addFile(Path.Combine(envCcDir.Trim(), "settings.json"));
                addFile(Path.Combine(envCcDir.Trim(), "settings.local.json"));
            }
            if (cfg != null && !string.IsNullOrWhiteSpace(cfg.CcProjectsDir))
            {
                try
                {
                    string parent = Path.GetDirectoryName(cfg.CcProjectsDir.TrimEnd('\\', '/'));
                    if (!string.IsNullOrEmpty(parent))
                    {
                        addFile(Path.Combine(parent, "settings.json"));
                        addFile(Path.Combine(parent, "settings.local.json"));
                    }
                }
                catch { }
            }
            string homeClaude = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".claude");
            addFile(Path.Combine(homeClaude, "settings.json"));
            addFile(Path.Combine(homeClaude, "settings.local.json"));

            for (int fi = 0; fi < files.Count; fi++)
            {
                Dictionary<string, object> root = null;
                try { root = JsonUtil.ReadDict(files[fi]); }
                catch { continue; }
                if (root == null) continue;

                string topModel = JsonUtil.GetString(root, "model", "").Trim();
                if (!string.IsNullOrEmpty(topModel))
                {
                    if (string.IsNullOrEmpty(defaultModel)) defaultModel = topModel;
                    addModel(topModel);
                }

                var env = JsonUtil.GetDict(root, "env");
                if (env != null)
                {
                    string mainModel = JsonUtil.GetString(env, "ANTHROPIC_MODEL", "").Trim();
                    if (!string.IsNullOrEmpty(mainModel))
                    {
                        if (string.IsNullOrEmpty(defaultModel)) defaultModel = mainModel;
                        addModel(mainModel);
                    }
                    foreach (var kv in env)
                    {
                        string k = kv.Key ?? "";
                        if (k.IndexOf("TOKEN", StringComparison.OrdinalIgnoreCase) >= 0 ||
                            k.IndexOf("KEY", StringComparison.OrdinalIgnoreCase) >= 0 ||
                            k.IndexOf("SECRET", StringComparison.OrdinalIgnoreCase) >= 0 ||
                            k.IndexOf("AUTH", StringComparison.OrdinalIgnoreCase) >= 0 ||
                            k.IndexOf("URL", StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            continue;
                        }
                        if (k.EndsWith("_MODEL", StringComparison.OrdinalIgnoreCase) && kv.Value != null)
                        {
                            addModel(Convert.ToString(kv.Value));
                        }
                    }
                }

                var avail = JsonUtil.GetStringList(root, "availableModels");
                for (int i = 0; i < avail.Count; i++) addModel(avail[i]);

                var modelSettings = JsonUtil.GetDict(root, "modelSettings");
                if (modelSettings != null)
                {
                    foreach (var kv in modelSettings) addModel(kv.Key);
                }

                var overrides = JsonUtil.GetDict(root, "modelOverrides");
                if (overrides != null)
                {
                    foreach (var kv in overrides)
                    {
                        if (kv.Value != null) addModel(Convert.ToString(kv.Value));
                    }
                }
            }

            if (result.Count == 0)
            {
                addModel("sonnet");
                addModel("opus");
                addModel("haiku");
            }
            return result;
        }

        private static string FirstLine(string s)
        {
            if (string.IsNullOrWhiteSpace(s)) return "";
            string trimmed = s.Trim();
            int idx = trimmed.IndexOfAny(new char[] { '\r', '\n' });
            return idx > 0 ? trimmed.Substring(0, idx).Trim() : trimmed;
        }
    }
}
