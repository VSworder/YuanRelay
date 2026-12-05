using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

namespace ProjectYuanTray
{
    internal sealed class OperationResult
    {
        public bool Ok { get; set; }
        public string Message { get; set; }
        public bool AdoptedExternal { get; set; }
    }

    internal sealed class AgyModelOption
    {
        public string Id { get; set; }
        public string DisplayName { get; set; }
        public string Label { get { return string.IsNullOrEmpty(DisplayName) ? Id : (DisplayName + " — " + Id); } }
    }

    internal sealed class ProcessManager : IDisposable
    {
        private const int SW_HIDE = 0;
        private const int SW_RESTORE = 9;
        private const uint ES_CONTINUOUS = 0x80000000;
        private const uint ES_SYSTEM_REQUIRED = 0x00000001;
        private const long MAX_STDOUT_LOG_BYTES = 5L * 1024 * 1024;
        private const int MAX_LOG_BUFFER_LINES = 400;

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("kernel32.dll")]
        private static extern uint SetThreadExecutionState(uint esFlags);

        private readonly LauncherStore _store;
        private readonly object _logLock = new object();
        private readonly List<string> _napcatBuffer = new List<string>();
        private readonly List<string> _relayBuffer = new List<string>();

        private Process _protocolProc;
        private IntPtr _protocolHwnd = IntPtr.Zero;
        private bool _protocolManaged;
        private bool _protocolExternalAdopted;
        private bool _protocolSilentMode;
        private string _protocolPreset = "";
        private bool _protocolStopping;

        private Process _relayProc;
        private bool _relayManaged;
        private bool _relayStopping;

        private string _lastDetectedWebUiUrl = "";
        private string _activeNapCatDir = "";
        private string _activeWebUiMode = "on_login";
        private bool _webUiAutoOpenedThisRun;
        private bool _waitingForManualLogin;

        public event Action<string> UnexpectedExit;
        public event Action<string> NapCatLogLine;
        public event Action<string> RelayLogLine;
        public event Action<string> NapCatLoggedInUin;
        public event Action<string> WebUiAutoOpened;

        public string LastDetectedWebUiUrl { get { return _lastDetectedWebUiUrl; } }

        public bool IsProtocolManagedByUs { get { return _protocolManaged && IsAlive(_protocolProc); } }
        public bool IsProtocolExternalAdopted { get { return _protocolExternalAdopted; } }
        public bool IsProtocolSilent { get { return _protocolSilentMode; } }
        public bool IsRelayManagedByUs { get { return _relayManaged && IsAlive(_relayProc); } }
        public int ManagedProtocolPid { get { return IsAlive(_protocolProc) ? _protocolProc.Id : 0; } }
        public int ManagedRelayPid { get { return IsAlive(_relayProc) ? _relayProc.Id : 0; } }

        public ProcessManager(LauncherStore store)
        {
            _store = store;
            TryAdoptOrphanProcesses();
        }

        public List<string> GetNapCatLogSnapshot()
        {
            lock (_logLock) { return new List<string>(_napcatBuffer); }
        }

        public List<string> GetRelayLogSnapshot()
        {
            lock (_logLock) { return new List<string>(_relayBuffer); }
        }

        public void ClearBuffers(bool napcat, bool relay)
        {
            lock (_logLock)
            {
                if (napcat) _napcatBuffer.Clear();
                if (relay) _relayBuffer.Clear();
            }
        }

        private void TryAdoptOrphanProcesses()
        {
            SavedPids saved = _store.LoadSavedPids();
            if (saved.ProtocolPid > 0 && saved.ManagedProtocol)
            {
                Process p = TryGetMatchingProcess(saved.ProtocolPid, saved.ProtocolExe);
                if (p != null)
                {
                    _protocolProc = p;
                    _protocolManaged = true;
                    _protocolPreset = saved.ProtocolPreset ?? "";
                    HookProcessExit(p, true);
                }
            }
            if (saved.RelayPid > 0)
            {
                Process p = TryGetMatchingProcess(saved.RelayPid, saved.RelayExe);
                if (p != null)
                {
                    _relayProc = p;
                    _relayManaged = true;
                    HookProcessExit(p, false);
                }
            }
        }

        private void PersistPids()
        {
            var p = new SavedPids();
            if (IsAlive(_protocolProc))
            {
                p.ProtocolPid = _protocolProc.Id;
                p.ProtocolExe = SafeProcessName(_protocolProc);
                p.ManagedProtocol = _protocolManaged;
                p.ProtocolPreset = _protocolPreset;
            }
            if (IsAlive(_relayProc))
            {
                p.RelayPid = _relayProc.Id;
                p.RelayExe = SafeProcessName(_relayProc);
            }
            _store.SavePids(p);
        }

        public void SetPreventSleep(bool enable)
        {
            try
            {
                SetThreadExecutionState(enable ? (ES_CONTINUOUS | ES_SYSTEM_REQUIRED) : ES_CONTINUOUS);
            }
            catch { }
        }

        public Task<OperationResult> StartProtocolAsync(LauncherSettings settings, Action<string> onProgress)
        {
            return StartProtocolInternalAsync(settings, onProgress, false);
        }

        public async Task<OperationResult> OpenNapCatQrConsoleAsync(LauncherSettings settings, Action<string> onProgress)
        {
            if (IsProtocolManagedByUs)
            {
                await StopProtocolAsync(false);
                await Task.Delay(500);
            }
            return await StartProtocolInternalAsync(settings, onProgress, true);
        }

        private async Task<OperationResult> StartProtocolInternalAsync(LauncherSettings settings, Action<string> onProgress, bool forceVisibleConsole)
        {
            string preset = (settings.ProtocolPreset ?? "napcat").ToLowerInvariant();
            string host, pq, parseErr;
            int port;
            if (!RelayClient.ParseWsEndpoint(settings.WsUrl, out host, out port, out pq, out parseErr))
            {
                return new OperationResult { Ok = false, Message = parseErr };
            }

            if (!forceVisibleConsole && await RelayClient.ProbeTcpPortAsync(host, port, 800))
            {
                if (!IsAlive(_protocolProc))
                {
                    _protocolManaged = false;
                    _protocolExternalAdopted = true;
                }
                return new OperationResult
                {
                    Ok = true,
                    AdoptedExternal = !_protocolManaged,
                    Message = string.Format("检测到 {0}:{1} 已在监听，已接管状态", host, port)
                };
            }

            if (preset == "snowluma")
            {
                return new OperationResult
                {
                    Ok = false,
                    Message = string.Format("端口 {0}:{1} 未监听。请先登录 QQ 并用 SnowLuma 完成注入后再启动。", host, port)
                };
            }

            if (preset == "custom" && !string.Equals(settings.CustomLaunchMode, "managed", StringComparison.OrdinalIgnoreCase))
            {
                return new OperationResult
                {
                    Ok = false,
                    Message = string.Format("端口 {0}:{1} 未监听。当前为外置协议端模式，请先启动你的 OneBot WebSocket 软件。", host, port)
                };
            }

            string exe, args, workDir;
            bool silent;

            if (preset == "napcat")
            {
                string dir, src;
                DependencyChecker.FindNapCatDir(_store, settings, out dir, out src);
                string err;
                if (!DependencyChecker.ValidateNapCatDir(dir, out exe, out args, out err))
                {
                    return new OperationResult { Ok = false, Message = "NapCat 启动失败：" + err };
                }
                workDir = dir;
                silent = !forceVisibleConsole && settings.NapCatSilent;
                _activeNapCatDir = dir;
                _activeWebUiMode = string.IsNullOrWhiteSpace(settings.NapCatWebUiMode) ? "on_login" : settings.NapCatWebUiMode;
                _lastDetectedWebUiUrl = "";
                _webUiAutoOpenedThisRun = false;
                _waitingForManualLogin = false;

                string quickUin = ResolveNapCatQuickLoginUin(settings);
                if (!forceVisibleConsole && !string.IsNullOrEmpty(quickUin))
                {
                    args = (args ?? "") + " -q " + quickUin;
                }
            }
            else
            {
                exe = settings.CustomExePath;
                args = settings.CustomArgs ?? "";
                workDir = !string.IsNullOrWhiteSpace(settings.CustomWorkDir)
                    ? settings.CustomWorkDir
                    : (Path.GetDirectoryName(exe) ?? _store.RootDir);
                silent = !forceVisibleConsole && !settings.CustomShowConsole;
                _activeNapCatDir = "";
                _activeWebUiMode = string.IsNullOrWhiteSpace(settings.NapCatWebUiMode) ? "on_login" : settings.NapCatWebUiMode;
                _webUiAutoOpenedThisRun = false;
                _waitingForManualLogin = false;
                if (string.IsNullOrWhiteSpace(exe) || !File.Exists(exe))
                {
                    return new OperationResult { Ok = false, Message = "自定义托管程序不存在：" + exe };
                }
            }

            try
            {
                _protocolStopping = false;
                _protocolExternalAdopted = false;
                _protocolHwnd = IntPtr.Zero;
                _protocolPreset = preset;
                _protocolSilentMode = silent;

                var psi = new ProcessStartInfo
                {
                    FileName = exe,
                    Arguments = args ?? "",
                    WorkingDirectory = workDir,
                    UseShellExecute = false,
                    CreateNoWindow = silent,
                    RedirectStandardOutput = silent,
                    RedirectStandardError = silent
                };
                if (silent)
                {
                    psi.StandardOutputEncoding = Encoding.UTF8;
                    psi.StandardErrorEncoding = Encoding.UTF8;
                    RotateLogIfNeeded(_store.NapCatStdoutLogPath);
                    AppendNapCatLog(string.Format("=== 启动无黑窗协议端 ({0:HH:mm:ss}): {1} {2} ===", DateTime.Now, Path.GetFileName(exe), args));
                }

                if (onProgress != null) onProgress(silent ? "正在无黑窗启动协议端…" : "正在打开独立终端启动协议端…");
                _protocolProc = new Process();
                _protocolProc.StartInfo = psi;
                _protocolProc.EnableRaisingEvents = true;
                if (silent)
                {
                    _protocolProc.OutputDataReceived += (s, e) => { if (e.Data != null) AppendNapCatLog(e.Data); };
                    _protocolProc.ErrorDataReceived += (s, e) => { if (e.Data != null) AppendNapCatLog("[stderr] " + e.Data); };
                }
                _protocolProc.Start();
                if (silent)
                {
                    _protocolProc.BeginOutputReadLine();
                    _protocolProc.BeginErrorReadLine();
                }

                _protocolManaged = true;
                HookProcessExit(_protocolProc, true);
                PersistPids();

                if (preset == "custom" && !string.IsNullOrWhiteSpace(settings.CustomWebUiUrl) &&
                    string.Equals(_activeWebUiMode, "always", StringComparison.OrdinalIgnoreCase))
                {
                    TryAutoOpenWebUi(settings.CustomWebUiUrl.Trim());
                }

                // 未进入 WebUI 登录流程默认等 30s；若触发了 WebUI 扫码/选号登录则自动放宽到 90s
                for (int i = 0; i < 180; i++)
                {
                    int limitSteps = (_waitingForManualLogin || _webUiAutoOpenedThisRun) ? 180 : 60;
                    if (i >= limitSteps) break;
                    if (_protocolProc.HasExited)
                    {
                        int code = _protocolProc.ExitCode;
                        _protocolManaged = false;
                        PersistPids();
                        return new OperationResult { Ok = false, Message = string.Format("协议端提前退出（退出码 {0}），请查看「实时控制台」", code) };
                    }
                    if (!silent) CaptureProtocolHwnd();
                    if (await RelayClient.ProbeTcpPortAsync(host, port, 400))
                    {
                        if (!silent) CaptureProtocolHwnd();
                        return new OperationResult
                        {
                            Ok = true,
                            Message = string.Format("协议端已就绪（PID {0} · {1}:{2}{3}）", _protocolProc.Id, host, port, silent ? " · 无黑窗" : " · 独立窗口")
                        };
                    }
                    if (onProgress != null && i % 2 == 0)
                    {
                        int sec = (i / 2) + 1;
                        if (_webUiAutoOpenedThisRun)
                        {
                            onProgress(string.Format("已打开 WebUI，请在浏览器完成登录… ({0}s / 90s)", sec));
                        }
                        else if (_waitingForManualLogin)
                        {
                            onProgress(string.Format("协议端等待登录（可点「打开 WebUI」或「独立终端扫码」）… ({0}s / 90s)", sec));
                        }
                        else
                        {
                            onProgress(string.Format("等待协议端端口 {0}:{1} 就绪… ({2}s)", host, port, sec));
                        }
                    }
                    await Task.Delay(500);
                }

                int waitedSec = (_waitingForManualLogin || _webUiAutoOpenedThisRun) ? 90 : 30;
                return new OperationResult
                {
                    Ok = false,
                    Message = string.Format("协议端进程仍在运行（PID {0}），但 {1} 秒内未监听 {2}:{3}（请在 WebUI 完成 QQ 登录后再点启动 Relay）", _protocolProc.Id, waitedSec, host, port)
                };
            }
            catch (Exception ex)
            {
                _protocolManaged = false;
                PersistPids();
                return new OperationResult { Ok = false, Message = "启动协议端异常：" + ex.Message };
            }
        }

        public OperationResult OpenProtocolWebUi(LauncherSettings settings)
        {
            string preset = (settings != null ? (settings.ProtocolPreset ?? "napcat") : "napcat").ToLowerInvariant();
            string url = "";
            if (preset == "napcat")
            {
                if (!string.IsNullOrWhiteSpace(_lastDetectedWebUiUrl))
                {
                    url = _lastDetectedWebUiUrl;
                }
                else
                {
                    string dir, src;
                    DependencyChecker.FindNapCatDir(_store, settings, out dir, out src);
                    url = DependencyChecker.TryReadNapCatWebUiUrl(dir);
                }
            }
            else if (preset == "custom")
            {
                url = settings != null ? (settings.CustomWebUiUrl ?? "").Trim() : "";
            }
            else
            {
                return new OperationResult { Ok = false, Message = "SnowLuma 为 QQ 注入模式，无内置 WebUI。" };
            }

            if (string.IsNullOrWhiteSpace(url))
            {
                return new OperationResult { Ok = false, Message = "未获取到 WebUI 地址（请确认已启动协议端或在「协议端设置」中填写 WebUI 地址）。" };
            }
            if (!url.StartsWith("http://", StringComparison.OrdinalIgnoreCase) &&
                !url.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                return new OperationResult { Ok = false, Message = "WebUI 地址必须以 http:// 或 https:// 开头。" };
            }
            try
            {
                Process.Start(new ProcessStartInfo { FileName = url, UseShellExecute = true });
                return new OperationResult { Ok = true, Message = "已在浏览器打开 WebUI：" + MaskUrlToken(url) };
            }
            catch (Exception ex)
            {
                return new OperationResult { Ok = false, Message = "打开浏览器失败：" + ex.Message };
            }
        }

        public static bool IsValidQqUin(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return false;
            return Regex.IsMatch(raw.Trim(), @"^\d{5,12}$");
        }

        private static string ResolveNapCatQuickLoginUin(LauncherSettings settings)
        {
            if (settings == null) return "";
            string mode = (settings.NapCatLoginMode ?? "manual").ToLowerInvariant();
            if (mode == "fixed")
            {
                return IsValidQqUin(settings.NapCatFixedUin) ? settings.NapCatFixedUin.Trim() : "";
            }
            if (mode == "last")
            {
                return IsValidQqUin(settings.NapCatLastLoginUin) ? settings.NapCatLastLoginUin.Trim() : "";
            }
            return "";
        }

        private void InspectNapCatLine(string line)
        {
            if (string.IsNullOrEmpty(line)) return;
            try
            {
                // 1. 捕获带 Token 的 WebUI 面板地址
                Match mUrl = Regex.Match(line, @"WebUi\s+User\s+Panel\s+Url:\s*(http://127\.0\.0\.1:\d+/webui[^\s]*)", RegexOptions.IgnoreCase);
                if (mUrl.Success)
                {
                    _lastDetectedWebUiUrl = mUrl.Groups[1].Value.Trim();
                    if (string.Equals(_activeWebUiMode, "always", StringComparison.OrdinalIgnoreCase))
                    {
                        TryAutoOpenWebUi(_lastDetectedWebUiUrl);
                    }
                    else if (_waitingForManualLogin && string.Equals(_activeWebUiMode, "on_login", StringComparison.OrdinalIgnoreCase))
                    {
                        TryAutoOpenWebUi(_lastDetectedWebUiUrl);
                    }
                }

                // 2. 检测是否进入需要人工扫码/选号登录的流程
                if (line.IndexOf("请扫描下面的二维码", StringComparison.Ordinal) >= 0 ||
                    line.IndexOf("没有 -q 指令指定快速登录", StringComparison.Ordinal) >= 0 ||
                    line.IndexOf("快速登录失败", StringComparison.Ordinal) >= 0)
                {
                    _waitingForManualLogin = true;
                    if (string.Equals(_activeWebUiMode, "on_login", StringComparison.OrdinalIgnoreCase))
                    {
                        string u = !string.IsNullOrWhiteSpace(_lastDetectedWebUiUrl)
                            ? _lastDetectedWebUiUrl
                            : DependencyChecker.TryReadNapCatWebUiUrl(_activeNapCatDir);
                        if (!string.IsNullOrWhiteSpace(u)) TryAutoOpenWebUi(u);
                    }
                }

                // 3. 捕获真实登录成功的 QQ 号，供「记住上次成功 QQ」自动记忆
                Match mUin = Regex.Match(line, @"(?:napcat_(\d{5,12})\.json加载|正在快速登录\s+(\d{5,12}))");
                if (mUin.Success)
                {
                    string uin = !string.IsNullOrEmpty(mUin.Groups[1].Value) ? mUin.Groups[1].Value : mUin.Groups[2].Value;
                    if (IsValidQqUin(uin) && NapCatLoggedInUin != null)
                    {
                        NapCatLoggedInUin(uin);
                    }
                }
            }
            catch { }
        }

        private void TryAutoOpenWebUi(string url)
        {
            if (_webUiAutoOpenedThisRun || string.IsNullOrWhiteSpace(url)) return;
            _webUiAutoOpenedThisRun = true;
            try
            {
                Process.Start(new ProcessStartInfo { FileName = url, UseShellExecute = true });
                if (WebUiAutoOpened != null) WebUiAutoOpened(MaskUrlToken(url));
            }
            catch { }
        }

        private static string MaskUrlToken(string url)
        {
            return Regex.Replace(url ?? "", @"([?&]token=)[^&\s]+", "$1***", RegexOptions.IgnoreCase);
        }

        public OperationResult OpenSnowLuma(LauncherSettings settings)
        {
            string dir, src;
            DependencyChecker.FindSnowLumaDir(settings, out dir, out src);
            string exe, err;
            if (!DependencyChecker.ValidateSnowLumaDir(dir, out exe, out err))
            {
                return new OperationResult { Ok = false, Message = "未找到 SnowLuma：" + err };
            }
            try
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = exe,
                    WorkingDirectory = Path.GetDirectoryName(exe) ?? dir,
                    UseShellExecute = true
                });
                return new OperationResult { Ok = true, Message = "已打开 SnowLuma：" + exe };
            }
            catch (Exception ex)
            {
                return new OperationResult { Ok = false, Message = "打开 SnowLuma 失败：" + ex.Message };
            }
        }

        public async Task<OperationResult> StartRelayAsync(string nodePath, int controlPort, string controlToken, Action<string> onProgress)
        {
            HealthInfo existing = await RelayClient.GetHealthAsync(controlPort, controlToken);
            if (existing.Reachable && existing.Ok)
            {
                return new OperationResult
                {
                    Ok = true,
                    AdoptedExternal = !IsAlive(_relayProc),
                    Message = string.Format("检测到 Relay 已在运行（PID {0}），已接管", existing.Pid)
                };
            }

            if (string.IsNullOrWhiteSpace(nodePath) || !File.Exists(nodePath))
            {
                return new OperationResult { Ok = false, Message = "未找到可用的 node.exe" };
            }

            string entryJs = Path.Combine(_store.RootDir, "src", "index.js");
            if (!File.Exists(entryJs))
            {
                return new OperationResult { Ok = false, Message = "缺少 src\\index.js" };
            }

            try
            {
                RotateLogIfNeeded(_store.RelayStdoutLogPath);
                AppendRelayLog(string.Format("=== 启动 Relay ({0:HH:mm:ss}) ===", DateTime.Now));

                _relayStopping = false;
                var psi = new ProcessStartInfo
                {
                    FileName = nodePath,
                    Arguments = "\"" + entryJs + "\"",
                    WorkingDirectory = _store.RootDir,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    StandardOutputEncoding = Encoding.UTF8,
                    StandardErrorEncoding = Encoding.UTF8
                };
                if (!psi.EnvironmentVariables.ContainsKey("NODE_USE_ENV_PROXY"))
                {
                    psi.EnvironmentVariables["NODE_USE_ENV_PROXY"] = "1";
                }

                if (onProgress != null) onProgress("正在后台无窗启动 YuanRelay …");
                _relayProc = new Process();
                _relayProc.StartInfo = psi;
                _relayProc.EnableRaisingEvents = true;
                _relayProc.OutputDataReceived += (s, e) => { if (e.Data != null) AppendRelayLog(e.Data); };
                _relayProc.ErrorDataReceived += (s, e) => { if (e.Data != null) AppendRelayLog("[stderr] " + e.Data); };
                _relayProc.Start();
                _relayProc.BeginOutputReadLine();
                _relayProc.BeginErrorReadLine();

                _relayManaged = true;
                HookProcessExit(_relayProc, false);
                PersistPids();

                for (int i = 0; i < 35; i++)
                {
                    if (_relayProc.HasExited)
                    {
                        int code = _relayProc.ExitCode;
                        _relayManaged = false;
                        PersistPids();
                        return new OperationResult
                        {
                            Ok = false,
                            Message = string.Format("Relay 启动后立即退出（退出码 {0}），请查看「实时控制台」", code)
                        };
                    }
                    string curToken = !string.IsNullOrEmpty(controlToken)
                        ? controlToken
                        : _store.GetEffectiveControlToken(_store.LoadRelayConfig());
                    HealthInfo h = await RelayClient.GetHealthAsync(controlPort, curToken);
                    if (h.Reachable && h.Ok)
                    {
                        return new OperationResult
                        {
                            Ok = true,
                            Message = string.Format("Relay 已就绪（PID {0} · OneBot：{1}）", h.Pid, h.OneBotConnected ? "已连接" : "连接中")
                        };
                    }
                    await Task.Delay(400);
                }

                return new OperationResult
                {
                    Ok = false,
                    Message = string.Format("Relay 进程已启动（PID {0}），但 15 秒内控制面 :{1} 未返回 200", _relayProc.Id, controlPort)
                };
            }
            catch (Exception ex)
            {
                _relayManaged = false;
                PersistPids();
                return new OperationResult { Ok = false, Message = "启动 Relay 异常：" + ex.Message };
            }
        }

        public async Task<OperationResult> StopRelayAsync(int controlPort, string controlToken)
        {
            _relayStopping = true;
            int targetPid = IsAlive(_relayProc) ? _relayProc.Id : 0;

            HealthInfo h = await RelayClient.GetHealthAsync(controlPort, controlToken);
            if (h.Reachable && h.Pid > 0) targetPid = h.Pid;

            if (h.Reachable)
            {
                await RelayClient.RequestShutdownAsync(controlPort, controlToken);
            }

            if (targetPid > 0)
            {
                for (int i = 0; i < 25; i++)
                {
                    if (!IsPidAlive(targetPid))
                    {
                        _relayManaged = false;
                        _relayProc = null;
                        PersistPids();
                        return new OperationResult { Ok = true, Message = "Relay 已优雅退出" };
                    }
                    await Task.Delay(200);
                }
                KillProcessTree(targetPid);
            }

            _relayManaged = false;
            _relayProc = null;
            PersistPids();
            return new OperationResult { Ok = true, Message = targetPid > 0 ? "Relay 已停止" : "Relay 未在运行" };
        }

        public Task<OperationResult> StopProtocolAsync(bool allowKillExternal)
        {
            return Task.Run(() =>
            {
                _protocolStopping = true;
                if (IsAlive(_protocolProc) && (_protocolManaged || allowKillExternal))
                {
                    int pid = _protocolProc.Id;
                    KillProcessTree(pid);
                    _protocolProc = null;
                    _protocolHwnd = IntPtr.Zero;
                    _protocolManaged = false;
                    _protocolExternalAdopted = false;
                    PersistPids();
                    return new OperationResult { Ok = true, Message = string.Format("协议端进程树已停止（PID {0}）", pid) };
                }
                _protocolExternalAdopted = false;
                return new OperationResult { Ok = true, Message = "未停止外部协议端" };
            });
        }

        public static Task<List<AgyModelOption>> FetchAgyModelsAsync(string agyCommand)
        {
            return Task.Run(() =>
            {
                var list = new List<AgyModelOption>();
                string exe = string.IsNullOrWhiteSpace(agyCommand) ? "agy" : agyCommand;
                if (!File.Exists(exe))
                {
                    string inPath = DependencyChecker.FindInPath("agy.exe");
                    if (!string.IsNullOrEmpty(inPath)) exe = inPath;
                }
                try
                {
                    var psi = new ProcessStartInfo
                    {
                        FileName = exe,
                        Arguments = "models",
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        RedirectStandardOutput = true,
                        RedirectStandardError = true,
                        StandardOutputEncoding = Encoding.UTF8,
                        StandardErrorEncoding = Encoding.UTF8
                    };
                    using (var p = Process.Start(psi))
                    {
                        if (p == null) return list;
                        Task<string> tOut = p.StandardOutput.ReadToEndAsync();
                        Task<string> tErr = p.StandardError.ReadToEndAsync();
                        if (!p.WaitForExit(10000))
                        {
                            try { p.Kill(); } catch { }
                            return list;
                        }
                        Task.WaitAll(new Task[] { tOut, tErr }, 1000);
                        string raw = tOut.IsCompleted ? tOut.Result : "";
                        string[] lines = raw.Split(new char[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
                        foreach (string line in lines)
                        {
                            int tab = line.IndexOf('\t');
                            if (tab <= 0) continue;
                            string id = line.Substring(0, tab).Trim();
                            string name = line.Substring(tab + 1).Trim();
                            if (!string.IsNullOrEmpty(id))
                            {
                                list.Add(new AgyModelOption { Id = id, DisplayName = name });
                            }
                        }
                    }
                }
                catch { }
                return list;
            });
        }

        public OperationResult ToggleProtocolWindow()
        {
            if (!IsAlive(_protocolProc))
            {
                return new OperationResult { Ok = false, Message = "当前没有托管中的协议端进程" };
            }
            if (_protocolSilentMode)
            {
                return new OperationResult { Ok = true, Message = "当前 NapCat 正以无黑窗静默模式运行，请直接在「实时控制台」查看输出，或点「独立终端扫码」" };
            }
            try
            {
                CaptureProtocolHwnd();
                if (_protocolHwnd == IntPtr.Zero)
                {
                    return new OperationResult { Ok = false, Message = "未获取到独立窗口句柄（由 Windows Terminal 托管时请直接切任务栏或改为默认无黑窗模式）" };
                }
                if (IsWindowVisible(_protocolHwnd))
                {
                    ShowWindow(_protocolHwnd, SW_HIDE);
                    return new OperationResult { Ok = true, Message = "已隐藏协议端窗口" };
                }
                ShowWindow(_protocolHwnd, SW_RESTORE);
                SetForegroundWindow(_protocolHwnd);
                return new OperationResult { Ok = true, Message = "已显示协议端窗口" };
            }
            catch (Win32Exception)
            {
                return new OperationResult { Ok = false, Message = "权限不足，无法跨权限操作窗口" };
            }
            catch (Exception ex)
            {
                return new OperationResult { Ok = false, Message = "切换窗口失败：" + ex.Message };
            }
        }

        private void CaptureProtocolHwnd()
        {
            if (!IsAlive(_protocolProc)) return;
            try
            {
                _protocolProc.Refresh();
                if (_protocolProc.MainWindowHandle != IntPtr.Zero) _protocolHwnd = _protocolProc.MainWindowHandle;
            }
            catch { }
        }

        private void HookProcessExit(Process proc, bool isProtocol)
        {
            try
            {
                proc.EnableRaisingEvents = true;
                proc.Exited += (s, e) =>
                {
                    if (isProtocol)
                    {
                        bool expected = _protocolStopping;
                        _protocolManaged = false;
                        _protocolHwnd = IntPtr.Zero;
                        PersistPids();
                        if (!expected && UnexpectedExit != null) UnexpectedExit("protocol");
                    }
                    else
                    {
                        bool expected = _relayStopping;
                        _relayManaged = false;
                        PersistPids();
                        if (!expected && UnexpectedExit != null) UnexpectedExit("relay");
                    }
                };
            }
            catch { }
        }

        private void RotateLogIfNeeded(string logPath)
        {
            try
            {
                if (!Directory.Exists(_store.DataDir)) Directory.CreateDirectory(_store.DataDir);
                if (File.Exists(logPath))
                {
                    var fi = new FileInfo(logPath);
                    if (fi.Length > MAX_STDOUT_LOG_BYTES)
                    {
                        string bak = logPath + ".1";
                        if (File.Exists(bak)) File.Delete(bak);
                        File.Move(logPath, bak);
                    }
                }
            }
            catch { }
        }

        private void AppendNapCatLog(string line)
        {
            string clean = StripAnsi(line);
            InspectNapCatLine(clean);
            lock (_logLock)
            {
                _napcatBuffer.Add(clean);
                if (_napcatBuffer.Count > MAX_LOG_BUFFER_LINES) _napcatBuffer.RemoveAt(0);
                try
                {
                    if (!Directory.Exists(_store.DataDir)) Directory.CreateDirectory(_store.DataDir);
                    File.AppendAllText(_store.NapCatStdoutLogPath, clean + Environment.NewLine, new UTF8Encoding(false));
                }
                catch { }
            }
            if (NapCatLogLine != null) NapCatLogLine(clean);
        }

        private void AppendRelayLog(string line)
        {
            string clean = StripAnsi(line);
            lock (_logLock)
            {
                _relayBuffer.Add(clean);
                if (_relayBuffer.Count > MAX_LOG_BUFFER_LINES) _relayBuffer.RemoveAt(0);
                try
                {
                    if (!Directory.Exists(_store.DataDir)) Directory.CreateDirectory(_store.DataDir);
                    File.AppendAllText(_store.RelayStdoutLogPath, clean + Environment.NewLine, new UTF8Encoding(false));
                }
                catch { }
            }
            if (RelayLogLine != null) RelayLogLine(clean);
        }

        private static string StripAnsi(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            return System.Text.RegularExpressions.Regex.Replace(s, @"\x1B\[[0-9;]*[A-Za-z]", "");
        }

        private static bool IsAlive(Process p)
        {
            if (p == null) return false;
            try { return !p.HasExited; }
            catch { return false; }
        }

        private static bool IsPidAlive(int pid)
        {
            try { using (var p = Process.GetProcessById(pid)) return !p.HasExited; }
            catch { return false; }
        }

        private static Process TryGetMatchingProcess(int pid, string expectedName)
        {
            try
            {
                var p = Process.GetProcessById(pid);
                if (p.HasExited) return null;
                if (!string.IsNullOrEmpty(expectedName) &&
                    !string.Equals(p.ProcessName, expectedName, StringComparison.OrdinalIgnoreCase))
                {
                    return null;
                }
                return p;
            }
            catch { return null; }
        }

        private static string SafeProcessName(Process p)
        {
            try { return p.ProcessName; }
            catch { return ""; }
        }

        private static void KillProcessTree(int pid)
        {
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = "taskkill",
                    Arguments = string.Format("/PID {0} /T /F", pid),
                    UseShellExecute = false,
                    CreateNoWindow = true
                };
                using (var p = Process.Start(psi))
                {
                    if (p != null) p.WaitForExit(5000);
                }
            }
            catch { }
        }

        public void Dispose()
        {
            SetPreventSleep(false);
        }
    }
}
