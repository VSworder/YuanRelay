using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using Map = System.Collections.Generic.Dictionary<string, object>;

namespace ProjectYuanTray
{
    internal sealed partial class MainWindow
    {
        private TextBlock _desktopSummary;
        private DesktopWindow _desktopWindow;

        private DockPanel BuildDesktopEntry()
        {
            var row = new DockPanel { Margin = new Thickness(0, 12, 0, 0) };
            var open = CreateFlatButton(I18n.T("管理桌面增强…", "Manage desktop access…"), 5);
            DockPanel.SetDock(open, Dock.Right);
            row.Children.Add(open);
            _desktopSummary = new TextBlock { VerticalAlignment = VerticalAlignment.Center, TextWrapping = TextWrapping.Wrap };
            _desktopSummary.SetResourceReference(TextBlock.ForegroundProperty, "FgSub");
            row.Children.Add(_desktopSummary);
            UpdateDesktopSummary(_lastHealth);
            open.Click += (s,e) =>
            {
                var node = new[] { _lastReport == null ? null : _lastReport.EffectiveNodePath,
                    _settings.NodePath, Path.Combine(_store.RootDir, "node.exe") }.FirstOrDefault(File.Exists);
                _desktopWindow = new DesktopWindow(_store.RootDir, node, _settings.Theme,
                    CreateFlatButton, CreatePrimaryButton, StyleComboBox) { Owner = this };
                _desktopWindow.SetHealth(_lastHealth);
                try { _desktopWindow.ShowDialog(); }
                finally { _desktopWindow = null; }
            };
            return row;
        }

        private void UpdateDesktopSummary(HealthInfo health)
        {
            if (_desktopSummary != null)
                _desktopSummary.Text = "Antigravity  ·  " + DesktopWindow.Connection(health);
            if (_desktopWindow != null) _desktopWindow.SetHealth(health);
        }
    }

    internal sealed class DesktopWindow : Window
    {
        private readonly string root, node;
        private readonly Func<string,double,Button> flat;
        private readonly StackPanel fields = new StackPanel(), entries = new StackPanel();
        private readonly TextBlock status, live, notice, waiting, instructions, grantTitle;
        private readonly ComboBox peer = new ComboBox(), project = new ComboBox(), session = new ComboBox();
        private readonly Button refresh, add, apply, disable, remove;
        private readonly List<Map> grants = new List<Map>();
        private Map snapshot;
        private bool busy, dirty, writing;

        private static string T(string zh, string en) { return I18n.T(zh,en); }
        private static string S(Map row, string key) { return JsonUtil.GetString(row,key,""); }
        private bool Flag(string key) { return JsonUtil.GetBool(snapshot,key,false); }
        private IEnumerable<Map> Rows(string key)
        {
            if (snapshot == null || !snapshot.ContainsKey(key)) return Enumerable.Empty<Map>();
            return ((snapshot[key] as object[]) ?? new object[0]).OfType<Map>();
        }
        private static string Short(string id) { return id.Substring(0,Math.Min(8,id.Length)); }

        internal static string Connection(HealthInfo health)
        {
            if (health == null || !health.Ok) return T("Relay 未连接", "Relay offline");
            if (!health.DesktopEnabled) return T("桌面接续未启用", "Desktop access off");
            return health.DesktopConnected ? T("桌面已连接","Desktop connected") : T("等待桌面连接","Waiting for desktop");
        }

        public void SetHealth(HealthInfo health) { live.Text = Connection(health); }

        private static TextBlock Label(string text, string color, double size)
        {
            var label = new TextBlock { Text = text, FontSize = size, TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0,4,0,4), VerticalAlignment = VerticalAlignment.Center };
            label.SetResourceReference(TextBlock.ForegroundProperty, color);
            return label;
        }

        private void Picker(string title, ComboBox box, Action<ComboBox> style)
        {
            fields.Children.Add(Label(title,"FgSub",12));
            box.Height = 33;
            box.Margin = new Thickness(0,0,0,5);
            style(box);
            fields.Children.Add(box);
        }

        internal DesktopWindow(string root, string node, string theme, Func<string,double,Button> flat,
            Func<string,Button> primary, Action<ComboBox> style)
        {
            this.root = root;
            this.node = node;
            this.flat = flat;
            ThemeManager.ApplyTheme(Resources, theme);
            SetResourceReference(BackgroundProperty,"BgWin");
            Title = T("Antigravity 桌面增强","Antigravity desktop access");
            WindowStartupLocation = WindowStartupLocation.CenterOwner;
            Width = 680; Height = Math.Min(730, SystemParameters.WorkArea.Height - 30);
            MinWidth = 520; MinHeight = 390;
            var page = new DockPanel { Margin = new Thickness(22,15,22,18) };
            Content = page;
            var top = new DockPanel();
            DockPanel.SetDock(top,Dock.Top);
            page.Children.Add(top);
            refresh = flat(T("刷新","Refresh"),5);
            DockPanel.SetDock(refresh,Dock.Right);
            top.Children.Add(refresh);
            live = Label("","AccentGold",13);
            DockPanel.SetDock(live,Dock.Right);
            live.Margin = new Thickness(8,0,14,0);
            top.Children.Add(live);
            status = Label("","FgMain",18);
            status.FontWeight = FontWeights.SemiBold;
            top.Children.Add(status);
            var bar = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right };
            DockPanel.SetDock(bar,Dock.Bottom);
            page.Children.Add(bar);
            disable = flat(T("停用","Disable"),5);
            remove = flat(T("卸载","Uninstall"),5);
            apply = primary(T("启用并保存","Enable and save"));
            foreach (var b in new[] {remove,disable,apply}) {
                b.Margin = new Thickness(8,10,0,0);
                bar.Children.Add(b);
            }
            notice = Label("","AccentAmber",13);
            DockPanel.SetDock(notice,Dock.Bottom);
            page.Children.Add(notice);
            page.Children.Add(new ScrollViewer { Content = fields, VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
                HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled, Margin = new Thickness(0,10,0,5) });
            fields.Margin = new Thickness(0,0,10,0);
            instructions = Label("","FgSub",13);
            fields.Children.Add(instructions);
            waiting = Label("","AccentAmber",13);
            fields.Children.Add(waiting);
            Picker(T("私聊账号","Private account"),peer,style);
            Picker(T("项目目录","Project folder"),project,style);
            Picker(T("桌面原会话","Original conversation"),session,style);
            project.SelectionChanged += (s,e) => LoadSessions();
            session.SelectionChanged += (s,e) => {
                session.ToolTip = session.SelectedItem == null ? null : S((Map)session.SelectedItem,"sessionId");
                UpdateButtons();
            };
            peer.SelectionChanged += (s,e) => UpdateButtons();
            session.DisplayMemberPath = "[label]";
            add = flat(T("加入授权列表","Add to list"),5);
            add.HorizontalAlignment = HorizontalAlignment.Right;
            fields.Children.Add(add);
            grantTitle = Label("","FgMain",15);
            fields.Children.Add(grantTitle);
            fields.Children.Add(entries);
            add.Click += (s,e) => {
                var item = session.SelectedItem as Map;
                if (item == null || peer.SelectedItem == null) return;
                grants.Add(new Map { {"peer",peer.SelectedItem}, {"workspace",S(item,"workspace")}, {"sessionId",S(item,"sessionId")} });
                Edit();
            };
            Loaded += async (s,e) => await Run("status");
            refresh.Click += async (s,e) => { if (Discard()) await Run("status"); };
            apply.Click += async (s,e) => await Run(grants.Count == 0 ? "clear" : "apply");
            disable.Click += async (s,e) => await Run("disable");
            remove.Click += async (s,e) => await Run("remove");
            Closing += (s,e) => { if (writing || !Discard()) e.Cancel = true; };
            UpdateButtons();
        }

        private bool Confirm(string prompt)
        {
            return MessageBox.Show(this,prompt,Title,MessageBoxButton.YesNo,MessageBoxImage.Warning,
                MessageBoxResult.No) == MessageBoxResult.Yes;
        }

        private bool Discard()
        {
            return !dirty || Confirm(T("放弃尚未保存的授权修改？","Discard unsaved access changes?"));
        }

        private void LoadSessions()
        {
            string folder = project.SelectedItem as string;
            project.ToolTip = folder;
            session.ItemsSource = Rows("sessions").Where(r => S(r,"workspace")==folder).ToList();
            session.SelectedIndex = session.Items.Count == 0 ? -1 : 0;
        }

        private void UpdateButtons()
        {
            if (add == null) return;
            bool valid = snapshot != null && !busy;
            bool canEnable = valid && !Flag("conflict") && Flag("app") && Flag("engine");
            fields.IsEnabled = valid;
            refresh.IsEnabled = !busy;
            disable.IsEnabled = valid && (Flag("enabled") || Flag("ready"));
            remove.IsEnabled = valid && !Flag("conflict") && (Flag("installed") || Flag("enabled") || Rows("grants").Any());
            bool clear = dirty && grants.Count == 0 && Rows("grants").Any();
            apply.Content = clear ? T("撤销全部并停用","Revoke all and disable")
                : Flag("installed") && Flag("enabled") && !Flag("ready") ? T("修复并启用","Repair and enable")
                : Flag("ready") && Flag("enabled") ? T("保存授权","Save access") : T("启用并保存","Enable and save");
            apply.IsEnabled = clear ? valid && !Flag("conflict") : canEnable && grants.Count > 0 && (dirty || !Flag("enabled") || !Flag("ready"));
            var selected = session.SelectedItem as Map;
            add.IsEnabled = canEnable && peer.SelectedItem != null && selected != null &&
                !grants.Any(g => S(g,"peer")==peer.SelectedItem.ToString() && S(g,"sessionId")==S(selected,"sessionId"));
        }

        private void Edit()
        {
            dirty = true;
            notice.Text = grants.Count == 0
                ? T("停用会保留上次保存的名单。撤销全部会清空名单。","Disable keeps saved grants. Revoke all clears the list.")
                : T("名单尚未保存。","Unsaved changes.");
            RenderGrants();
        }

        private void RenderGrants()
        {
            entries.Children.Clear();
            grantTitle.Text = T("授权列表","Access list") + "  ·  " + grants.Count;
            foreach (var grant in grants)
            {
                string id = S(grant,"sessionId");
                var match = Rows("sessions").FirstOrDefault(r => S(r,"sessionId")==id && S(r,"workspace")==S(grant,"workspace"));
                var row = new DockPanel { Margin = new Thickness(0,3,0,3) };
                var del = flat(T("移除","Remove"),5);
                del.VerticalAlignment = VerticalAlignment.Center;
                DockPanel.SetDock(del,Dock.Right);
                del.Click += (s,e) => { grants.Remove(grant); Edit(); };
                row.Children.Add(del);
                var info = new StackPanel { Margin = new Thickness(0,0,12,0), ToolTip = id };
                bool valid = match != null && peer.Items.Contains(S(grant,"peer"));
                info.Children.Add(Label(S(grant,"peer") + "  ·  " + (match == null ? Short(id) : S(match,"label")),
                    valid ? "FgMain" : "AccentAmber",13));
                info.Children.Add(Label(S(grant,"workspace") + (valid ? "" : T("  ·  请重新核对授权","  ·  Check access")),"FgSub",12));
                row.Children.Add(info);
                entries.Children.Add(row);
            }
            UpdateButtons();
        }

        private void Render(Map data)
        {
            snapshot = data;
            dirty = false;
            status.Text = Flag("conflict") ? T("安装冲突","Installation conflict")
                : !Flag("installed") ? T("尚未安装","Not installed")
                : !Flag("enabled") && !Flag("ready") ? T("已安装 · 已停用","Installed · Off")
                : !Flag("ready") ? T("需要修复","Repair needed")
                : Flag("enabled") ? T("已安装 · 已启用","Installed · On") : T("本地已停用","Locally disabled");
            foreach (var r in Rows("sessions")) r["label"] = S(r,"title") + "  ·  " + Short(S(r,"sessionId"));
            peer.ItemsSource = JsonUtil.GetStringList(data,"peers");
            peer.SelectedIndex = peer.Items.Count == 0 ? -1 : 0;
            project.ItemsSource = Rows("sessions").Select(r=>S(r,"workspace")).Distinct().ToList();
            project.SelectedIndex = project.Items.Count == 0 ? -1 : 0;
            LoadSessions();
            instructions.Text = Flag("invalidGlobal") ? Error("global") : Flag("conflict") ? Error("conflict")
                : !Flag("app") ? Error("app") : !Flag("engine") ? Error("engine")
                : peer.Items.Count == 0 ? T("请先启用聊天渠道，添加允许私聊的账号。使用通配符时需先私聊一次。","Enable a channel and allow a private account. Wildcard accounts must message Relay first.")
                : project.Items.Count == 0 ? T("未找到能核实项目目录的桌面会话。请在桌面项目中发言后刷新。","No verified conversations. Send a message in a desktop project, then refresh.")
                : T("每条授权只允许一个私聊账号接续指定项目中的一条会话。连接后用 /h agy 查看，再用 /u 编号 绑定。","Each grant lets one account continue one conversation in one project. Once connected, use /h agy and /u N.");
            var pending = new List<string>();
            foreach (var job in Rows("pending"))
            {
                string id = S(job,"id");
                var match = Rows("sessions").FirstOrDefault(r => S(r,"sessionId")==id);
                DateTime when;
                pending.Add((match == null ? Short(id) : S(match,"label")) + "  ·  " +
                    (DateTime.TryParse(S(job,"time"),out when) ? when.ToLocalTime().ToString("g") : S(job,"time")));
            }
            waiting.Text = pending.Count == 0 ? "" : T("进行中或待核对，请在对应私聊用 /s 查看，勿重发。","Active or unconfirmed. Check /s in the original chat before retrying.") + "\n" + string.Join("\n",pending);
            waiting.Visibility = pending.Count == 0 ? Visibility.Collapsed : Visibility.Visible;
            grants.Clear();
            grants.AddRange(Rows("grants"));
            RenderGrants();
        }

        private static string Error(string code)
        {
            switch (code)
            {
                case "node": return T("未找到 Node.js，请先检查启动器依赖。","Node.js missing. Check launcher dependencies.");
                case "engine": return T("请先启用 agy 引擎和桌面会话读取，重启 Relay 后刷新。","Enable agy and desktop session discovery, restart Relay and refresh.");
                case "app": return T("未检测到完整的 Antigravity、全局配置或本地组件。请先启动一次桌面端并检查安装目录。","Missing Antigravity, global config or worker. Start the app once and check installation paths.");
                case "conflict": return T("发现同名组件或安装文件已被修改，无法安全覆盖。可停用本地接续。","Another installation or a modified component was found. You can disable local access.");
                case "changed": return T("配置已变动。请刷新后重新核对名单。","Configuration changed. Refresh and check the list.");
                case "grant": case "workspace": return T("私聊账号或原会话目录无法核实。请刷新并移除失效授权。","Account or folder could not be verified. Refresh and remove stale grants.");
                case "rollback": return T("回滚未完成。请检查 data/desktop-backups 中的备份。","Rollback incomplete. Check data/desktop-backups.");
                case "global": case "config": case "state": return T("无法安全读取配置，请检查文件。","Cannot read the settings safely. Check the file.") + " (" + code + ")";
                default: return T("管理操作失败，请检查目录权限、文件和 Node.js 版本。","Operation failed. Check permissions, files and Node.js version.") + " (" + code + ")";
            }
        }

        private string Prompt(string action)
        {
            string text = action == "apply"
                ? T("启用列表中的 " + grants.Count + " 条授权？\n手机消息将以你的身份发送，桌面模型可调用工具。Sidecar 会在沙箱外以当前用户权限运行。",
                    "Enable " + grants.Count + " grants?\nMessages will be sent as you. The desktop model may use tools. The Sidecar runs outside the sandbox with your user privileges.")
                : action == "clear" ? T("撤销全部授权并停用接续？组件将保留。","Revoke all access and disable? The Sidecar will remain installed.")
                : action == "disable" ? T("停用接续并保留上次保存的名单？","Disable access and retain the last saved list?")
                : T("卸载组件并清空全部授权？待核对记录会保留。","Uninstall and clear all grants? Pending records will be kept.");
            if (action != "apply") text += T("\n已提交的桌面任务不会停止。","\nAlready submitted desktop tasks will continue.");
            return text + "\n\n" + (Flag("conflict") ? T("仅修改本地 Relay 配置。","Only local Relay settings will change.")
                : T("允许更新 Relay 配置、Antigravity 全局配置和 YuanRelay 专用 Sidecar 文件。","Allow changes to Relay settings, Antigravity global settings and YuanRelay Sidecar files."))
                + T("\n原文件备份至 ","\nOriginal files backed up in ") + S(snapshot,"backups");
        }

        internal static Map InvokeSetup(string root, string node, string request)
        {
            if (!File.Exists(node)) return new Map { {"error","node"} };
            var start = new ProcessStartInfo {
                FileName = node, Arguments = "\"" + Path.Combine(root,"src","agy-setup.js") + "\"",
                WorkingDirectory = root, CreateNoWindow = true, UseShellExecute = false,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
            };
            using (var child = Process.Start(start))
            {
                var output = child.StandardOutput.ReadToEndAsync();
                var errors = child.StandardError.ReadToEndAsync();
                byte[] bytes = Encoding.UTF8.GetBytes(request);
                child.StandardInput.BaseStream.Write(bytes,0,bytes.Length);
                child.StandardInput.Close();
                child.WaitForExit();
                Task.WaitAll(output,errors);
                var data = JsonUtil.ParseDict(output.Result);
                return data ?? new Map { {"error","helper"} };
            }
        }

        private async Task Run(string action)
        {
            if (busy || (action != "status" && !Confirm(Prompt(action)))) return;
            busy = true;
            writing = action != "status";
            UpdateButtons();
            notice.Text = writing ? T("正在保存…","Saving…") : T("正在读取本机状态…","Reading local status…");
            string result = "";
            try
            {
                if (writing)
                {
                    string request = new JavaScriptSerializer().Serialize(new {action=action, revision=S(snapshot,"revision"), grants=grants});
                    var change = await Task.Run(() => InvokeSetup(root,node,request));
                    if (!JsonUtil.GetBool(change,"ok",false)) { notice.Text = Error(S(change,"error")); return; }
                    dirty = false;
                    result = action == "apply" ? T("已保存。若连接未建立，请重启 Antigravity 和 Relay。","Saved. Restart Antigravity and Relay if they do not connect.")
                        : action == "clear" ? T("全部授权已撤销，接续已停用。","All access revoked and disabled.")
                        : action == "remove" ? T("已卸载。重启 Antigravity 可结束旧组件。","Uninstalled. Restart Antigravity to stop the old worker.")
                        : T("已停用本地接续，保留已保存的授权。","Local access disabled. Saved grants retained.");
                }
                snapshot = null;
                var data = await Task.Run(() => InvokeSetup(root,node,"{\"action\":\"status\"}"));
                if (!JsonUtil.GetBool(data,"ok",false))
                {
                    status.Text = T("读取失败","Unavailable");
                    notice.Text = result + " " + Error(S(data,"error"));
                    return;
                }
                Render(data);
                notice.Text = result;
            }
            catch (Exception ex) { notice.Text = result + " " + Error(ex.GetType().Name); }
            finally { busy = writing = false; UpdateButtons(); }
        }
    }
}
