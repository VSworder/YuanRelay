using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using Microsoft.Win32;

namespace ProjectYuanTray
{
    internal sealed class LauncherSettings
    {
        public string NodePath { get; set; }
        public string Theme { get; set; }
        public string Language { get; set; }
        public bool AutoRestart { get; set; }
        public bool PreventSleep { get; set; }
        public bool LaunchAtStartup { get; set; }
        public bool AutoStartServices { get; set; }
        public bool NapCatSilent { get; set; }

        // "napcat" | "snowluma" | "custom"
        public string ProtocolPreset { get; set; }
        public string WsUrl { get; set; }
        public string NapCatDir { get; set; }
        // "manual" | "last" | "fixed"
        public string NapCatLoginMode { get; set; }
        public string NapCatFixedUin { get; set; }
        public string NapCatLastLoginUin { get; set; }
        // "on_login" | "always" | "never"
        public string NapCatWebUiMode { get; set; }
        public string SnowLumaDir { get; set; }

        // "external" | "managed"
        public string CustomLaunchMode { get; set; }
        public string CustomExePath { get; set; }
        public string CustomArgs { get; set; }
        public string CustomWorkDir { get; set; }
        public string CustomWebUiUrl { get; set; }
        public bool CustomShowConsole { get; set; }

        public LauncherSettings()
        {
            NodePath = "";
            Theme = "starlit";
            Language = "zh";
            AutoRestart = false;
            PreventSleep = false;
            LaunchAtStartup = false;
            AutoStartServices = false;
            NapCatSilent = true;
            ProtocolPreset = "napcat";
            WsUrl = "ws://127.0.0.1:3001";
            NapCatDir = "";
            NapCatLoginMode = "manual";
            NapCatFixedUin = "";
            NapCatLastLoginUin = "";
            NapCatWebUiMode = "on_login";
            SnowLumaDir = "";
            CustomLaunchMode = "external";
            CustomExePath = "";
            CustomArgs = "";
            CustomWorkDir = "";
            CustomWebUiUrl = "";
            CustomShowConsole = false;
        }
    }

    internal sealed class SavedPids
    {
        public int ProtocolPid { get; set; }
        public string ProtocolExe { get; set; }
        public bool ManagedProtocol { get; set; }
        public string ProtocolPreset { get; set; }
        public int RelayPid { get; set; }
        public string RelayExe { get; set; }

        public SavedPids()
        {
            ProtocolExe = "";
            ProtocolPreset = "";
            RelayExe = "";
        }
    }

    internal sealed class RelayConfigSnapshot
    {
        public bool Exists { get; set; }
        public string ParseError { get; set; }

        public bool CcEnabled { get; set; }
        public string CcCommand { get; set; }
        public List<string> CcCommandArgs { get; set; }
        public string CcProjectsDir { get; set; }

        public bool DshEnabled { get; set; }
        public string DshNodePath { get; set; }
        public string DshBinJs { get; set; }
        public string DshSessionsDir { get; set; }
        public string DshTransport { get; set; }

        public bool AgyEnabled { get; set; }
        public string AgyCommand { get; set; }

        public bool CodexEnabled { get; set; }
        public string CodexCommand { get; set; }

        public bool OpenCodeEnabled { get; set; }
        public string OpenCodeCommand { get; set; }
        public string OpenCodeModel { get; set; }

        public bool OneBotEnabled { get; set; }
        public string OneBotUrl { get; set; }
        public string OneBotAccessToken { get; set; }
        public List<string> OneBotAllowUsers { get; set; }
        public List<string> OneBotAllowGroups { get; set; }

        public bool TelegramEnabled { get; set; }
        public string TelegramBotToken { get; set; }
        public string TelegramApiBase { get; set; }
        public List<string> TelegramAllowUsers { get; set; }

        public bool DiscordEnabled { get; set; }
        public string DiscordBotToken { get; set; }
        public List<string> DiscordAllowUsers { get; set; }

        public bool FeishuEnabled { get; set; }
        public string FeishuAppId { get; set; }
        public string FeishuAppSecret { get; set; }
        public string FeishuDomain { get; set; }
        public List<string> FeishuAllowUsers { get; set; }

        public bool DispatchEnabled { get; set; }
        public string DispatchHarness { get; set; }
        public string DispatchModel { get; set; }
        public string DispatchCcModel { get; set; }
        public string DispatchEffort { get; set; }
        public string DispatchAgyMode { get; set; }
        public string DispatchCharterPath { get; set; }
        public int ControlPort { get; set; }
        public string ControlToken { get; set; }

        public bool BalanceEnabled { get; set; }
        public string BalanceSettingsPath { get; set; }
        public string BalanceEndpoint { get; set; }

        public RelayConfigSnapshot()
        {
            CcCommandArgs = new List<string>();
            OneBotAllowUsers = new List<string>();
            OneBotAllowGroups = new List<string>();
            TelegramAllowUsers = new List<string>();
            DiscordAllowUsers = new List<string>();
            FeishuAllowUsers = new List<string>();
            TelegramBotToken = "";
            TelegramApiBase = "https://api.telegram.org";
            DiscordBotToken = "";
            FeishuAppId = "";
            FeishuAppSecret = "";
            FeishuDomain = "feishu";
            OneBotUrl = "ws://127.0.0.1:3001";
            ControlPort = 3101;
            DispatchHarness = "cc";
            DispatchModel = "";
            DispatchCcModel = "";
            DispatchEffort = "medium";
            DispatchAgyMode = "";
            DshTransport = "acp";
        }
    }

    internal sealed class LauncherStore
    {
        public string RootDir { get; private set; }
        public string DataDir { get; private set; }
        public string ConfigPath { get; private set; }
        public string LauncherJsonPath { get; private set; }
        public string PidsJsonPath { get; private set; }
        public string RelayPidPath { get; private set; }
        public string ControlTokenPath { get; private set; }
        public string RelayLogPath { get; private set; }
        public string RelayStdoutLogPath { get; private set; }
        public string NapCatStdoutLogPath { get; private set; }

        private const string StartupRunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string StartupValueName = "YuanRelay";

        public static bool IsWindowsStartupEnabled(string exePath)
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(StartupRunKey, false))
                {
                    if (key == null) return false;
                    string val = key.GetValue(StartupValueName) as string;
                    if (string.IsNullOrWhiteSpace(val)) return false;
                    if (string.IsNullOrWhiteSpace(exePath)) return true;
                    return val.IndexOf(exePath, StringComparison.OrdinalIgnoreCase) >= 0;
                }
            }
            catch
            {
                return false;
            }
        }

        public static bool SetWindowsStartupEnabled(bool enable, string exePath, out string error)
        {
            error = null;
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(StartupRunKey, true))
                {
                    if (key == null)
                    {
                        error = "无法打开 HKCU 启动项注册表键";
                        return false;
                    }
                    if (enable)
                    {
                        string cmd = "\"" + exePath + "\" --autostart";
                        key.SetValue(StartupValueName, cmd, RegistryValueKind.String);
                    }
                    else
                    {
                        if (key.GetValue(StartupValueName) != null)
                        {
                            key.DeleteValue(StartupValueName, false);
                        }
                    }
                    return true;
                }
            }
            catch (Exception ex)
            {
                error = ex.Message;
                return false;
            }
        }

        public LauncherStore(string rootDir)
        {
            RootDir = rootDir;
            DataDir = Path.Combine(rootDir, "data");
            ConfigPath = Path.Combine(rootDir, "config.json");
            LauncherJsonPath = Path.Combine(DataDir, "launcher.json");
            PidsJsonPath = Path.Combine(DataDir, "launcher-pids.json");
            RelayPidPath = Path.Combine(DataDir, "relay.pid");
            ControlTokenPath = Path.Combine(DataDir, "control-token");
            RelayLogPath = Path.Combine(DataDir, "relay.log");
            RelayStdoutLogPath = Path.Combine(DataDir, "relay-stdout.log");
            NapCatStdoutLogPath = Path.Combine(DataDir, "napcat-stdout.log");
        }

        public LauncherSettings LoadLauncherSettings(RelayConfigSnapshot relayCfg)
        {
            var s = new LauncherSettings();
            if (relayCfg != null && !string.IsNullOrWhiteSpace(relayCfg.OneBotUrl))
            {
                s.WsUrl = relayCfg.OneBotUrl;
            }
            try
            {
                var root = JsonUtil.ReadDict(LauncherJsonPath);
                if (root == null) return s;
                s.NodePath = JsonUtil.GetString(root, "nodePath", "");
                string th = JsonUtil.GetString(root, "theme", "starlit").ToLowerInvariant();
                s.Theme = (th == "parchment") ? "parchment" : "starlit";
                string lang = JsonUtil.GetString(root, "language", "zh").ToLowerInvariant();
                s.Language = (lang == "en") ? "en" : "zh";
                s.AutoRestart = JsonUtil.GetBool(root, "autoRestart", false);
                s.PreventSleep = JsonUtil.GetBool(root, "preventSleep", false);
                s.LaunchAtStartup = JsonUtil.GetBool(root, "launchAtStartup", false);
                s.AutoStartServices = JsonUtil.GetBool(root, "autoStartServices", false);
                s.NapCatSilent = JsonUtil.GetBool(root, "napcatSilent", true);

                var proto = JsonUtil.GetDict(root, "protocol");
                if (proto != null)
                {
                    string preset = JsonUtil.GetString(proto, "preset", "napcat").ToLowerInvariant();
                    if (preset == "napcat" || preset == "snowluma" || preset == "custom") s.ProtocolPreset = preset;
                    string savedUrl = JsonUtil.GetString(proto, "wsUrl", "");
                    if (!string.IsNullOrWhiteSpace(savedUrl)) s.WsUrl = savedUrl;
                    s.NapCatDir = JsonUtil.GetString(proto, "napcatDir", "");
                    string nlm = JsonUtil.GetString(proto, "napcatLoginMode", "manual").ToLowerInvariant();
                    if (nlm == "manual" || nlm == "last" || nlm == "fixed") s.NapCatLoginMode = nlm;
                    s.NapCatFixedUin = JsonUtil.GetString(proto, "napcatFixedUin", "");
                    s.NapCatLastLoginUin = JsonUtil.GetString(proto, "napcatLastLoginUin", "");
                    string nwm = JsonUtil.GetString(proto, "napcatWebUiMode", "on_login").ToLowerInvariant();
                    if (nwm == "on_login" || nwm == "always" || nwm == "never") s.NapCatWebUiMode = nwm;
                    s.SnowLumaDir = JsonUtil.GetString(proto, "snowlumaDir", "");

                    var custom = JsonUtil.GetDict(proto, "custom");
                    if (custom != null)
                    {
                        string lm = JsonUtil.GetString(custom, "launchMode", "external").ToLowerInvariant();
                        s.CustomLaunchMode = (lm == "managed") ? "managed" : "external";
                        s.CustomExePath = JsonUtil.GetString(custom, "exePath", "");
                        s.CustomArgs = JsonUtil.GetString(custom, "args", "");
                        s.CustomWorkDir = JsonUtil.GetString(custom, "workDir", "");
                        s.CustomWebUiUrl = JsonUtil.GetString(custom, "webUiUrl", "");
                        s.CustomShowConsole = JsonUtil.GetBool(custom, "showConsole", true);
                    }
                }
            }
            catch
            {
                // Ignore corrupted launcher.json and fall back to defaults
            }
            // Prefer config.json onebot.url when it exists and differs? Keep launcher wsUrl synced explicitly on save.
            return s;
        }

        public void SaveLauncherSettings(LauncherSettings s)
        {
            var custom = new Dictionary<string, object>();
            custom["launchMode"] = s.CustomLaunchMode ?? "external";
            custom["exePath"] = s.CustomExePath ?? "";
            custom["args"] = s.CustomArgs ?? "";
            custom["workDir"] = s.CustomWorkDir ?? "";
            custom["webUiUrl"] = s.CustomWebUiUrl ?? "";
            custom["showConsole"] = s.CustomShowConsole;

            var proto = new Dictionary<string, object>();
            proto["preset"] = s.ProtocolPreset ?? "napcat";
            proto["wsUrl"] = s.WsUrl ?? "ws://127.0.0.1:3001";
            proto["napcatDir"] = s.NapCatDir ?? "";
            proto["napcatLoginMode"] = s.NapCatLoginMode ?? "manual";
            proto["napcatFixedUin"] = s.NapCatFixedUin ?? "";
            proto["napcatLastLoginUin"] = s.NapCatLastLoginUin ?? "";
            proto["napcatWebUiMode"] = s.NapCatWebUiMode ?? "on_login";
            proto["snowlumaDir"] = s.SnowLumaDir ?? "";
            proto["custom"] = custom;

            var root = new Dictionary<string, object>();
            root["nodePath"] = s.NodePath ?? "";
            root["theme"] = s.Theme ?? "starlit";
            root["language"] = s.Language ?? "zh";
            root["autoRestart"] = s.AutoRestart;
            root["preventSleep"] = s.PreventSleep;
            root["launchAtStartup"] = s.LaunchAtStartup;
            root["autoStartServices"] = s.AutoStartServices;
            root["napcatSilent"] = s.NapCatSilent;
            root["protocol"] = proto;

            JsonUtil.WriteAtomic(LauncherJsonPath, root, false);
        }

        public SavedPids LoadSavedPids()
        {
            var p = new SavedPids();
            try
            {
                var d = JsonUtil.ReadDict(PidsJsonPath);
                if (d == null) return p;
                p.ProtocolPid = JsonUtil.GetInt(d, "protocolPid", 0);
                p.ProtocolExe = JsonUtil.GetString(d, "protocolExe", "");
                p.ManagedProtocol = JsonUtil.GetBool(d, "managedProtocol", false);
                p.ProtocolPreset = JsonUtil.GetString(d, "protocolPreset", "");
                p.RelayPid = JsonUtil.GetInt(d, "relayPid", 0);
                p.RelayExe = JsonUtil.GetString(d, "relayExe", "");
            }
            catch { }
            return p;
        }

        public void SavePids(SavedPids p)
        {
            try
            {
                var d = new Dictionary<string, object>();
                d["protocolPid"] = p.ProtocolPid;
                d["protocolExe"] = p.ProtocolExe ?? "";
                d["managedProtocol"] = p.ManagedProtocol;
                d["protocolPreset"] = p.ProtocolPreset ?? "";
                d["relayPid"] = p.RelayPid;
                d["relayExe"] = p.RelayExe ?? "";
                JsonUtil.WriteAtomic(PidsJsonPath, d, false);
            }
            catch { }
        }

        public RelayConfigSnapshot LoadRelayConfig()
        {
            var snap = new RelayConfigSnapshot();
            if (!File.Exists(ConfigPath))
            {
                snap.Exists = false;
                return snap;
            }
            snap.Exists = true;
            try
            {
                var root = JsonUtil.ReadDict(ConfigPath);
                var cc = JsonUtil.GetDict(root, "cc");
                if (cc != null)
                {
                    snap.CcEnabled = JsonUtil.GetBool(cc, "enabled", true);
                    snap.CcCommand = JsonUtil.GetString(cc, "command", "claude");
                    snap.CcCommandArgs = JsonUtil.GetStringList(cc, "commandArgs");
                    snap.CcProjectsDir = JsonUtil.GetString(cc, "projectsDir", "");
                }
                else
                {
                    snap.CcEnabled = true;
                    snap.CcCommand = "claude";
                }

                var dsh = JsonUtil.GetDict(root, "dsh");
                if (dsh != null)
                {
                    snap.DshEnabled = JsonUtil.GetBool(dsh, "enabled", false);
                    snap.DshNodePath = JsonUtil.GetString(dsh, "nodePath", "");
                    snap.DshBinJs = JsonUtil.GetString(dsh, "binJs", "");
                    snap.DshSessionsDir = JsonUtil.GetString(dsh, "sessionsDir", "");
                    snap.DshTransport = JsonUtil.GetString(dsh, "transport", "acp");
                }

                var agy = JsonUtil.GetDict(root, "agy");
                if (agy != null)
                {
                    snap.AgyEnabled = JsonUtil.GetBool(agy, "enabled", false);
                    snap.AgyCommand = JsonUtil.GetString(agy, "command", "agy");
                }

                var codex = JsonUtil.GetDict(root, "codex");
                if (codex != null)
                {
                    snap.CodexEnabled = JsonUtil.GetBool(codex, "enabled", false);
                    snap.CodexCommand = JsonUtil.GetString(codex, "command", "codex");
                }

                var opencode = JsonUtil.GetDict(root, "opencode");
                if (opencode != null)
                {
                    snap.OpenCodeEnabled = JsonUtil.GetBool(opencode, "enabled", false);
                    snap.OpenCodeCommand = JsonUtil.GetString(opencode, "command", "opencode");
                    snap.OpenCodeModel = JsonUtil.GetString(opencode, "model", "");
                }

                var ob = JsonUtil.GetDict(root, "onebot");
                if (ob != null)
                {
                    snap.OneBotEnabled = JsonUtil.GetBool(ob, "enabled", false);
                    snap.OneBotUrl = JsonUtil.GetString(ob, "url", "ws://127.0.0.1:3001");
                    snap.OneBotAccessToken = JsonUtil.GetString(ob, "accessToken", "");
                    snap.OneBotAllowUsers = JsonUtil.GetStringList(ob, "allowUsers");
                    snap.OneBotAllowGroups = JsonUtil.GetStringList(ob, "allowGroups");
                }

                var tg = JsonUtil.GetDict(root, "telegram");
                if (tg != null)
                {
                    snap.TelegramEnabled = JsonUtil.GetBool(tg, "enabled", false);
                    snap.TelegramBotToken = JsonUtil.GetString(tg, "botToken", "");
                    snap.TelegramApiBase = JsonUtil.GetString(tg, "apiBase", "https://api.telegram.org");
                    snap.TelegramAllowUsers = JsonUtil.GetStringList(tg, "allowUsers");
                }

                var dc = JsonUtil.GetDict(root, "discord");
                if (dc != null)
                {
                    snap.DiscordEnabled = JsonUtil.GetBool(dc, "enabled", false);
                    snap.DiscordBotToken = JsonUtil.GetString(dc, "botToken", "");
                    snap.DiscordAllowUsers = JsonUtil.GetStringList(dc, "allowUsers");
                }

                var fs = JsonUtil.GetDict(root, "feishu");
                if (fs != null)
                {
                    snap.FeishuEnabled = JsonUtil.GetBool(fs, "enabled", false);
                    snap.FeishuAppId = JsonUtil.GetString(fs, "appId", "");
                    snap.FeishuAppSecret = JsonUtil.GetString(fs, "appSecret", "");
                    snap.FeishuDomain = JsonUtil.GetString(fs, "domain", "feishu");
                    snap.FeishuAllowUsers = JsonUtil.GetStringList(fs, "allowUsers");
                }

                var disp = JsonUtil.GetDict(root, "dispatch");
                if (disp != null)
                {
                    snap.DispatchEnabled = JsonUtil.GetBool(disp, "enabled", true);
                    snap.DispatchHarness = JsonUtil.GetString(disp, "harness", "cc");
                    snap.DispatchModel = JsonUtil.GetString(disp, "model", "");
                    snap.DispatchCcModel = JsonUtil.GetString(disp, "ccModel", "");
                    snap.DispatchEffort = JsonUtil.GetString(disp, "effort", "medium");
                    snap.DispatchAgyMode = JsonUtil.GetString(disp, "agyMode", "auto");
                    snap.DispatchCharterPath = JsonUtil.GetString(disp, "charterPath", Path.Combine(RootDir, "dispatch", "charter.md"));
                    snap.ControlPort = JsonUtil.GetInt(disp, "controlPort", 3101);
                    snap.ControlToken = JsonUtil.GetString(disp, "controlToken", "");
                }
                else
                {
                    snap.DispatchEnabled = true;
                    snap.DispatchCharterPath = Path.Combine(RootDir, "dispatch", "charter.md");
                }

                var bal = JsonUtil.GetDict(root, "balance");
                if (bal != null)
                {
                    snap.BalanceEnabled = JsonUtil.GetBool(bal, "enabled", true);
                    snap.BalanceSettingsPath = JsonUtil.GetString(bal, "settingsPath", "");
                    snap.BalanceEndpoint = JsonUtil.GetString(bal, "endpoint", null);
                }
                else
                {
                    snap.BalanceEnabled = true;
                }
            }
            catch (Exception ex)
            {
                snap.ParseError = ex.Message;
            }
            return snap;
        }

        public string GetEffectiveControlToken(RelayConfigSnapshot snap)
        {
            if (snap != null && !string.IsNullOrWhiteSpace(snap.ControlToken))
            {
                return snap.ControlToken.Trim();
            }
            try
            {
                if (File.Exists(ControlTokenPath))
                {
                    string s = File.ReadAllText(ControlTokenPath, Encoding.UTF8).Trim();
                    if (!string.IsNullOrEmpty(s)) return s;
                }
            }
            catch { }
            return "";
        }

        public void MutateRelayConfig(Action<Dictionary<string, object>> mutator)
        {
            Dictionary<string, object> root = File.Exists(ConfigPath)
                ? JsonUtil.ReadDict(ConfigPath)
                : new Dictionary<string, object>();
            mutator(root);
            JsonUtil.WriteAtomic(ConfigPath, root, true);
        }
    }
}
