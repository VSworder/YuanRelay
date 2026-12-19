using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using System.Windows.Shell;
using System.Windows.Threading;
using Microsoft.Win32;

namespace ProjectYuanTray
{
    internal sealed partial class MainWindow : Window
    {
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int RegisterWindowMessage(string lpString);

        private readonly LauncherStore _store;
        private readonly ProcessManager _pm;
        private readonly EventWaitHandle _wakeEvent;
        private readonly int _wmTaskbarCreated;

        private LauncherSettings _settings;
        private RelayConfigSnapshot _relayCfg;
        private CheckReport _lastReport;
        private List<AgyModelOption> _agyModels = new List<AgyModelOption>();

        private bool _busy;
        private bool _exiting;
        private bool _trayHintShown;
        private bool _loadingUi;
        private DateTime _lastAutoRestartUtc = DateTime.MinValue;
        private string _activeTab = "overview";
        private string _activeLogSource = "napcat";

        private bool _lastPortListening;
        private HealthInfo _lastHealth;
        private TrayHealthState _currentTrayState = TrayHealthState.Stopped;
        private System.Drawing.Icon _currentIcon;
        private NativeTrayIcon _trayIcon;
        private System.Windows.Forms.ContextMenuStrip _trayMenu;
        private System.Windows.Forms.ToolStripMenuItem _miStatusHeader;
        private DispatcherTimer _pollTimer;

        // Dynamic UI references
        private Border _titleStarHost;
        private Button _btnLangToggle;
        private Button _btnThemeToggle;
        private Border _sidebarStarHost;
        private TextBlock _tbSidebarTrayStatus;
        private Border _sidebarStatusPill;
        private TextBlock _tbSidebarStatusText;
        private Ellipse _navOverviewDot;
        private Border _navDepsBadge;
        private TextBlock _tbNavDepsBadge;
        private TextBlock _tbNavProtoBadge;
        private Dictionary<string, Button> _navButtons = new Dictionary<string, Button>();

        private CheckBox _chkPreventSleep;
        private CheckBox _chkAutoRestart;
        private CheckBox _chkLaunchAtStartup;
        private CheckBox _chkAutoStartServices;
        private readonly bool _autoStartLaunch;
        private bool _autoStartTriggered;
        private bool _startupInitialized;
        private bool _wndHookAttached;

        private Border _dirtyBanner;
        private Dictionary<string, UIElement> _tabViews = new Dictionary<string, UIElement>();

        // Tab 1: Overview
        private TextBlock _tbHeroTitle;
        private TextBlock _tbHeroSub;
        private Border _heroBadge;
        private TextBlock _tbHeroBadge;
        private Button _btnStartAll;
        private Button _btnStopAll;

        private Ellipse _protoDot;
        private TextBlock _tbProtoCardTitle;
        private Border _protoPill;
        private TextBlock _tbProtoPill;
        private TextBlock _tbProtoAddr;
        private TextBlock _tbProtoMeta;
        private Button _btnStartProto;
        private Button _btnStopProto;
        private Button _btnOpenWebUi;
        private Button _btnQrScan;

        private Ellipse _relayDot;
        private Border _relayPill;
        private TextBlock _tbRelayPill;
        private TextBlock _tbRelayMeta;
        private Button _btnStartRelay;
        private Button _btnStopRelay;
        private Button _btnRestartRelay;

        private CheckBox _chkDispatchEnabled;
        private WrapPanel _pnlEngineControls;
        private TextBlock _tbPureCmdHint;
        private Button _btnEngCc;
        private Button _btnEngAgy;
        private ComboBox _cmbAgyModel;
        private Button _btnRefreshModels;
        private ComboBox _cmbCcModel;
        private ComboBox _cmbCcEffort;
        private Button _btnSaveEngine;
        private string _selectedHarness = "cc";

        private TextBlock _tbQuickDepsSummary;

        // Overview 4-channel & 5-harness status cards
        private Dictionary<string, Ellipse> _ovChDots = new Dictionary<string, Ellipse>();
        private Dictionary<string, Border> _ovChPills = new Dictionary<string, Border>();
        private Dictionary<string, TextBlock> _ovChPillTexts = new Dictionary<string, TextBlock>();
        private Dictionary<string, TextBlock> _ovChSubs = new Dictionary<string, TextBlock>();

        private Dictionary<string, Ellipse> _ovEngDots = new Dictionary<string, Ellipse>();
        private Dictionary<string, Border> _ovEngPills = new Dictionary<string, Border>();
        private Dictionary<string, TextBlock> _ovEngPillTexts = new Dictionary<string, TextBlock>();
        private Dictionary<string, TextBlock> _ovEngSubs = new Dictionary<string, TextBlock>();

        // Tab 2: Dependencies
        private StackPanel _depsListPanel;
        private Button _btnRecheck;
        private Button _btnClearLock;

        // Tab 3: Protocol
        private Dictionary<string, Border> _presetCards = new Dictionary<string, Border>();
        private TextBox _txtWsUrl;
        private PasswordBox _pwdToken;
        private TextBox _txtTokenPlain;
        private CheckBox _chkShowToken;
        private TextBlock _tbWsTestResult;
        private Button _btnTestWs;

        private StackPanel _pnlNapCatCfg;
        private TextBox _txtNapCatDir;
        private CheckBox _chkNapCatSilent;
        private RadioButton _rbNcLoginManual;
        private RadioButton _rbNcLoginLast;
        private RadioButton _rbNcLoginFixed;
        private TextBox _txtNcFixedUin;
        private Button _btnNcClearLast;
        private WrapPanel _pnlNcKnownUins;
        private RadioButton _rbWebUiOnLogin;
        private RadioButton _rbWebUiAlways;
        private RadioButton _rbWebUiNever;
        private StackPanel _pnlSnowLumaCfg;
        private TextBox _txtSnowLumaDir;
        private StackPanel _pnlCustomCfg;
        private RadioButton _rbCustomExternal;
        private RadioButton _rbCustomManaged;
        private TextBox _txtCustomExe;
        private TextBox _txtCustomArgs;
        private TextBox _txtCustomWebUiUrl;

        // Multi-channel controls (OneBot toggle + Telegram / Discord / Feishu)
        private CheckBox _chkOneBotEnabled;
        private CheckBox _chkTgEnabled;
        private PasswordBox _pwdTgToken;
        private TextBox _txtTgUsers;
        private CheckBox _chkDcEnabled;
        private PasswordBox _pwdDcToken;
        private TextBox _txtDcUsers;
        private CheckBox _chkFsEnabled;
        private TextBox _txtFsAppId;
        private PasswordBox _pwdFsSecret;
        private TextBox _txtFsUsers;

        // Tab 4: Logs
        private Button _btnLogNapCat;
        private Button _btnLogRelay;
        private TextBox _txtLogConsole;

        // Footer
        private TextBlock _tbFooterStatus;

        public MainWindow(LauncherStore store, EventWaitHandle wakeEvent, bool autoStartLaunch = false)
        {
            _store = store;
            _wakeEvent = wakeEvent;
            _autoStartLaunch = autoStartLaunch;
            _wmTaskbarCreated = RegisterWindowMessage("TaskbarCreated");

            _pm = new ProcessManager(store);
            _pm.UnexpectedExit += OnProcessUnexpectedExit;
            _pm.NapCatLogLine += line => OnLiveLogLine("napcat", line);
            _pm.RelayLogLine += line => OnLiveLogLine("relay", line);
            _pm.NapCatLoggedInUin += OnNapCatLoggedInUin;
            _pm.WebUiAutoOpened += url => SetStatus(I18n.T("已自动打开 WebUI：", "Auto-opened WebUI: ") + url);

            _relayCfg = _store.LoadRelayConfig();
            _settings = _store.LoadLauncherSettings(_relayCfg);
            I18n.SetLanguage(_settings.Language);

            ThemeManager.ApplyTheme(this.Resources, _settings.Theme);
            ConfigureWindowChrome();
            InitializeTrayMenu();
            BuildUi();
            BindSettingsToUi();
            SwitchTab("overview");

            _pollTimer = new DispatcherTimer();
            _pollTimer.Interval = TimeSpan.FromSeconds(3);
            _pollTimer.Tick += async (s, e) => await PollLiveStatusAsync();

            SystemEvents.PowerModeChanged += OnPowerModeChanged;
            SystemEvents.SessionEnding += OnSessionEnding;
            StartWakeListener();

            this.SourceInitialized += OnSourceInitialized;
            this.Loaded += async (s, e) => await RunStartupSequenceAsync();
            this.Closing += OnWindowClosing;
        }

        public void InitializeForBackgroundStart()
        {
            this.ShowInTaskbar = false;
            IntPtr hwnd = new WindowInteropHelper(this).EnsureHandle();
            if (!_wndHookAttached)
            {
                HwndSource src = HwndSource.FromHwnd(hwnd);
                if (src != null)
                {
                    src.AddHook(WndProcHook);
                    _wndHookAttached = true;
                }
            }
            InitNativeTray("BackgroundStart");
            Dispatcher.BeginInvoke(new Action(async () => await RunStartupSequenceAsync()), DispatcherPriority.Background);
        }

        private async Task RunStartupSequenceAsync()
        {
            if (_startupInitialized) return;
            _startupInitialized = true;

            _pm.SetPreventSleep(_settings.PreventSleep);
            await RunSelfCheckAsync();
            await PollLiveStatusAsync();
            _pollTimer.Start();
            RefreshAgyModelsBackground();

            if (!_autoStartTriggered && _settings.AutoStartServices)
            {
                _autoStartTriggered = true;
                bool alreadyUp = (_lastHealth != null && _lastHealth.Reachable && _lastHealth.Ok);
                if (!alreadyUp && _lastReport != null && _lastReport.CanStartAll)
                {
                    SetStatus(I18n.T("已触发自动一键启动服务…", "Auto-starting services..."));
                    await StartAllAsync();
                }
            }
        }

        private void ConfigureWindowChrome()
        {
            this.Title = I18n.T("YuanRelay · 本地多引擎 AI 控制台", "YuanRelay · Local Multi-Engine AI Console");
            this.Width = 980;
            this.Height = 680;
            this.MinWidth = 860;
            this.MinHeight = 600;
            this.WindowStartupLocation = WindowStartupLocation.CenterScreen;
            this.FontFamily = new FontFamily("Microsoft YaHei UI, Segoe UI");
            this.FontSize = 13;
            this.SetResourceReference(Window.BackgroundProperty, "BgWin");
            this.SetResourceReference(Window.ForegroundProperty, "FgMain");
            this.WindowStyle = WindowStyle.None;
            this.ResizeMode = ResizeMode.CanResize;

            var chrome = new WindowChrome();
            chrome.CaptionHeight = 40;
            chrome.CornerRadius = new CornerRadius(10);
            chrome.GlassFrameThickness = new Thickness(1);
            chrome.ResizeBorderThickness = new Thickness(6);
            WindowChrome.SetWindowChrome(this, chrome);
        }

        private void OnSourceInitialized(object sender, EventArgs e)
        {
            IntPtr hwnd = new WindowInteropHelper(this).Handle;
            if (!_wndHookAttached)
            {
                HwndSource src = HwndSource.FromHwnd(hwnd);
                if (src != null)
                {
                    src.AddHook(WndProcHook);
                    _wndHookAttached = true;
                }
            }
            if (_trayIcon == null || !_trayIcon.IsAdded)
            {
                InitNativeTray("SourceInitialized");
            }
        }

        private IntPtr WndProcHook(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
        {
            if (_trayIcon != null && msg == NativeTrayIcon.WM_TRAYICON)
            {
                _trayIcon.HandleWndProc(msg, lParam);
                handled = true;
                return IntPtr.Zero;
            }
            if (_wmTaskbarCreated != 0 && msg == _wmTaskbarCreated)
            {
                try
                {
                    if (_trayIcon != null)
                    {
                        _trayIcon.ForceReadd();
                        UpdateTrayStatusText();
                    }
                }
                catch { }
            }
            return IntPtr.Zero;
        }

        // ---------- UI Construction ----------

        private void BuildUi()
        {
            var outer = new Border();
            outer.SetResourceReference(Border.BorderBrushProperty, "BorderMain");
            outer.BorderThickness = new Thickness(1);
            outer.SetResourceReference(Border.BackgroundProperty, "BgWin");

            var mainGrid = new Grid();
            mainGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(42) }); // Title bar
            mainGrid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) }); // Body

            // 1. Custom Title Bar
            var titleBar = new Border();
            titleBar.SetResourceReference(Border.BackgroundProperty, "BgSidebar");
            titleBar.SetResourceReference(Border.BorderBrushProperty, "BorderMain");
            titleBar.BorderThickness = new Thickness(0, 0, 0, 1);
            titleBar.Padding = new Thickness(14, 0, 10, 0);

            var tbGrid = new Grid();
            tbGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            tbGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            var titleLeft = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            _titleStarHost = new Border { Width = 20, Height = 20, Margin = new Thickness(0, 0, 8, 0) };
            var tbTitle = new TextBlock { Text = I18n.T("YuanRelay · 本地多引擎 AI 控制台", "YuanRelay · Local Multi-Engine AI Console"), FontWeight = FontWeights.SemiBold, FontSize = 13, VerticalAlignment = VerticalAlignment.Center };
            tbTitle.SetResourceReference(TextBlock.ForegroundProperty, "FgMain");
            titleLeft.Children.Add(_titleStarHost);
            titleLeft.Children.Add(tbTitle);

            var titleRight = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            WindowChrome.SetIsHitTestVisibleInChrome(titleRight, true);

            _btnLangToggle = CreateFlatButton(I18n.T("EN", "中文"), 6);
            _btnLangToggle.Margin = new Thickness(0, 0, 6, 0);
            _btnLangToggle.ToolTip = I18n.T("切换界面语言（中文 / English）", "Switch UI language (English / 中文)");
            _btnLangToggle.Click += (s, e) => ToggleLanguage();

            _btnThemeToggle = CreateFlatButton(_settings.Theme == "parchment" ? I18n.T("☾ 深灰机械", "☾ Dark Slate") : I18n.T("☀ 极简浅灰", "☀ Light Slate"), 6);
            _btnThemeToggle.Margin = new Thickness(0, 0, 8, 0);
            _btnThemeToggle.Click += (s, e) => ToggleTheme();

            var btnMin = CreateFlatButton("—", 6);
            btnMin.Width = 30;
            btnMin.Margin = new Thickness(0, 0, 4, 0);
            btnMin.Click += (s, e) => { this.WindowState = WindowState.Minimized; };

            var btnToTray = CreateFlatButton(I18n.T("收进托盘", "To Tray"), 6);
            btnToTray.Margin = new Thickness(0, 0, 4, 0);
            btnToTray.Click += (s, e) => HideToTray();

            var btnClose = CreateFlatButton("✕", 6);
            btnClose.Width = 30;
            btnClose.ToolTip = I18n.T("默认收进系统托盘（真正退出请点底部「退出程序」）", "Minimize to system tray (click Exit at bottom to quit)");
            btnClose.Click += (s, e) => HideToTray();

            titleRight.Children.Add(_btnLangToggle);
            titleRight.Children.Add(_btnThemeToggle);
            titleRight.Children.Add(btnMin);
            titleRight.Children.Add(btnToTray);
            titleRight.Children.Add(btnClose);

            Grid.SetColumn(titleLeft, 0);
            Grid.SetColumn(titleRight, 1);
            tbGrid.Children.Add(titleLeft);
            tbGrid.Children.Add(titleRight);
            titleBar.Child = tbGrid;

            Grid.SetRow(titleBar, 0);
            mainGrid.Children.Add(titleBar);

            // 2. Body: Left Sidebar + Right Content
            var bodyGrid = new Grid();
            bodyGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(232) });
            bodyGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            UIElement sidebar = BuildSidebar();
            UIElement content = BuildRightContent();
            Grid.SetColumn(sidebar, 0);
            Grid.SetColumn(content, 1);
            bodyGrid.Children.Add(sidebar);
            bodyGrid.Children.Add(content);

            Grid.SetRow(bodyGrid, 1);
            mainGrid.Children.Add(bodyGrid);

            outer.Child = mainGrid;
            this.Content = outer;
        }

        private UIElement BuildSidebar()
        {
            var sideBorder = new Border();
            sideBorder.SetResourceReference(Border.BackgroundProperty, "BgSidebar");
            sideBorder.SetResourceReference(Border.BorderBrushProperty, "BorderMain");
            sideBorder.BorderThickness = new Thickness(0, 0, 1, 0);
            sideBorder.Padding = new Thickness(14);

            var dock = new DockPanel { LastChildFill = true };

            // Bottom panel (Tray badge + Toggles)
            var bottomStack = new StackPanel { Margin = new Thickness(0, 12, 0, 0) };
            DockPanel.SetDock(bottomStack, Dock.Bottom);

            var trayCard = new Border { CornerRadius = new CornerRadius(10), Padding = new Thickness(10, 8, 10, 8), BorderThickness = new Thickness(1), Margin = new Thickness(0, 0, 0, 10) };
            trayCard.SetResourceReference(Border.BackgroundProperty, "BgCard2");
            trayCard.SetResourceReference(Border.BorderBrushProperty, "BorderSoft");
            var trayRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            _sidebarStarHost = new Border { Width = 26, Height = 26, Margin = new Thickness(0, 0, 10, 0) };
            var trayTextStack = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            var trayTitle = new TextBlock { Text = I18n.T("YuanRelay 托盘", "YuanRelay Tray"), FontSize = 12, FontWeight = FontWeights.SemiBold };
            trayTitle.SetResourceReference(TextBlock.ForegroundProperty, "FgMain");
            _tbSidebarTrayStatus = new TextBlock { Text = I18n.T("初始化中…", "Initializing..."), FontSize = 11 };
            _tbSidebarTrayStatus.SetResourceReference(TextBlock.ForegroundProperty, "FgMuted");
            trayTextStack.Children.Add(trayTitle);
            trayTextStack.Children.Add(_tbSidebarTrayStatus);
            trayRow.Children.Add(_sidebarStarHost);
            trayRow.Children.Add(trayTextStack);
            trayCard.Child = trayRow;
            bottomStack.Children.Add(trayCard);

            _chkPreventSleep = new CheckBox { Content = I18n.T("运行期间阻止系统休眠", "Prevent sleep while running"), Margin = new Thickness(2, 0, 0, 8), FontSize = 12 };
            _chkPreventSleep.SetResourceReference(CheckBox.ForegroundProperty, "FgSub");
            _chkPreventSleep.Checked += OnOptionToggleChanged;
            _chkPreventSleep.Unchecked += OnOptionToggleChanged;

            _chkAutoRestart = new CheckBox { Content = I18n.T("进程崩溃自动重启", "Auto-restart on crash"), Margin = new Thickness(2, 0, 0, 8), FontSize = 12 };
            _chkAutoRestart.SetResourceReference(CheckBox.ForegroundProperty, "FgSub");
            _chkAutoRestart.Checked += OnOptionToggleChanged;
            _chkAutoRestart.Unchecked += OnOptionToggleChanged;

            _chkLaunchAtStartup = new CheckBox
            {
                Content = I18n.T("开机自动启动", "Launch at Windows startup"),
                Margin = new Thickness(2, 0, 0, 8),
                FontSize = 12,
                ToolTip = I18n.T("写入当前用户启动项（HKCU\\...\\Run），登录桌面后静默入托盘", "Add to HKCU\\...\\Run and start silently in system tray at logon")
            };
            _chkLaunchAtStartup.SetResourceReference(CheckBox.ForegroundProperty, "FgSub");
            _chkLaunchAtStartup.Checked += OnStartupToggleChanged;
            _chkLaunchAtStartup.Unchecked += OnStartupToggleChanged;

            _chkAutoStartServices = new CheckBox
            {
                Content = I18n.T("启动后自动一键启动", "Auto-start services on launch"),
                Margin = new Thickness(2, 0, 0, 0),
                FontSize = 12,
                ToolTip = I18n.T("打开启动器（含开机自启）自检通过后自动执行「一键启动」", "Automatically run Start All after self-check passes")
            };
            _chkAutoStartServices.SetResourceReference(CheckBox.ForegroundProperty, "FgSub");
            _chkAutoStartServices.Checked += OnOptionToggleChanged;
            _chkAutoStartServices.Unchecked += OnOptionToggleChanged;

            bottomStack.Children.Add(_chkPreventSleep);
            bottomStack.Children.Add(_chkAutoRestart);
            bottomStack.Children.Add(_chkLaunchAtStartup);
            bottomStack.Children.Add(_chkAutoStartServices);
            dock.Children.Add(bottomStack);

            // Top: Avatar Identity Card + Nav buttons
            var topStack = new StackPanel();

            var idCard = new Border { CornerRadius = new CornerRadius(12), Padding = new Thickness(10), BorderThickness = new Thickness(1), Margin = new Thickness(0, 0, 0, 14) };
            idCard.SetResourceReference(Border.BackgroundProperty, "BgCard");
            idCard.SetResourceReference(Border.BorderBrushProperty, "BorderMain");
            var idRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

            // Avatar (with embedded avatar.jpg) or mechanical Constructivist YR emblem (release default)
            var ring = new Border { Width = 52, Height = 52, CornerRadius = new CornerRadius(12), Padding = new Thickness(2), Margin = new Thickness(0, 0, 10, 0) };
            BitmapImage bmp = LoadEmbeddedAvatar();
            if (bmp != null)
            {
                ring.CornerRadius = new CornerRadius(26);
                ring.SetResourceReference(Border.BackgroundProperty, "YuanGrad");
                var avatarCircle = new Ellipse { Width = 48, Height = 48 };
                avatarCircle.Fill = new ImageBrush(bmp) { Stretch = Stretch.UniformToFill };
                ring.Child = avatarCircle;
            }
            else
            {
                ring.Background = Brushes.Transparent;
                ring.Padding = new Thickness(0);
                ring.Child = ThemeManager.CreateFourPointStarVisual(50, null);
            }

            var idInfo = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            var nameRow = new StackPanel { Orientation = Orientation.Horizontal };
            var tbName = new TextBlock { Text = "YuanRelay", FontSize = 15, FontWeight = FontWeights.Bold };
            tbName.SetResourceReference(TextBlock.ForegroundProperty, "FgMain");
            nameRow.Children.Add(tbName);

            _sidebarStatusPill = new Border { CornerRadius = new CornerRadius(9), Padding = new Thickness(7, 2, 7, 2), Margin = new Thickness(0, 5, 0, 0), HorizontalAlignment = HorizontalAlignment.Left };
            _sidebarStatusPill.SetResourceReference(Border.BackgroundProperty, "PillIdleBg");
            _tbSidebarStatusText = new TextBlock { Text = I18n.T("● 待机未启动", "● Idle"), FontSize = 11, FontWeight = FontWeights.Medium };
            _tbSidebarStatusText.SetResourceReference(TextBlock.ForegroundProperty, "StatusIdle");
            _sidebarStatusPill.Child = _tbSidebarStatusText;

            idInfo.Children.Add(nameRow);
            idInfo.Children.Add(_sidebarStatusPill);
            idRow.Children.Add(ring);
            idRow.Children.Add(idInfo);
            idCard.Child = idRow;
            topStack.Children.Add(idCard);

            // Nav Items
            _navOverviewDot = new Ellipse { Width = 8, Height = 8 };
            _navOverviewDot.SetResourceReference(Ellipse.FillProperty, "StatusIdle");
            topStack.Children.Add(CreateNavButton("overview", "◈", I18n.T("总览与启停", "Overview"), _navOverviewDot));

            _navDepsBadge = new Border { CornerRadius = new CornerRadius(6), Padding = new Thickness(6, 1, 6, 1) };
            _navDepsBadge.SetResourceReference(Border.BackgroundProperty, "PillIdleBg");
            _tbNavDepsBadge = new TextBlock { Text = "…", FontSize = 11, FontFamily = new FontFamily("Consolas") };
            _tbNavDepsBadge.SetResourceReference(TextBlock.ForegroundProperty, "StatusIdle");
            _navDepsBadge.Child = _tbNavDepsBadge;
            topStack.Children.Add(CreateNavButton("deps", "✓", I18n.T("依赖自检", "Dependencies"), _navDepsBadge));

            _tbNavProtoBadge = new TextBlock { Text = "NapCat", FontSize = 11 };
            _tbNavProtoBadge.SetResourceReference(TextBlock.ForegroundProperty, "FgMuted");
            topStack.Children.Add(CreateNavButton("protocol", "⚡", I18n.T("协议端设置", "Channels & WS"), _tbNavProtoBadge));

            var logTag = new TextBlock { Text = I18n.T("无黑窗", "Silent"), FontSize = 11 };
            logTag.SetResourceReference(TextBlock.ForegroundProperty, "FgMuted");
            topStack.Children.Add(CreateNavButton("logs", "⌨", I18n.T("实时控制台", "Live Console"), logTag));

            dock.Children.Add(topStack);
            sideBorder.Child = dock;
            return sideBorder;
        }

        private Button CreateNavButton(string key, string glyph, string label, UIElement rightBadge)
        {
            var btn = new Button
            {
                Margin = new Thickness(0, 0, 0, 5),
                HorizontalContentAlignment = HorizontalAlignment.Stretch,
                Cursor = Cursors.Hand,
                Padding = new Thickness(11, 9, 11, 9),
                BorderThickness = new Thickness(1),
                Background = Brushes.Transparent,
                BorderBrush = Brushes.Transparent
            };
            btn.Template = CreateRoundedButtonTemplate(new CornerRadius(9));

            var g = new Grid();
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            var left = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            var tbGlyph = new TextBlock { Text = glyph, Width = 18, FontSize = 13 };
            tbGlyph.SetResourceReference(TextBlock.ForegroundProperty, "AccentGold");
            var tbLabel = new TextBlock { Text = label, FontSize = 13, FontWeight = FontWeights.Medium };
            tbLabel.SetResourceReference(TextBlock.ForegroundProperty, "FgMain");
            left.Children.Add(tbGlyph);
            left.Children.Add(tbLabel);

            Grid.SetColumn(left, 0);
            g.Children.Add(left);
            if (rightBadge != null)
            {
                rightBadge.SetValue(FrameworkElement.VerticalAlignmentProperty, VerticalAlignment.Center);
                Grid.SetColumn(rightBadge, 1);
                g.Children.Add(rightBadge);
            }
            btn.Content = g;
            btn.Click += (s, e) => SwitchTab(key);
            _navButtons[key] = btn;
            return btn;
        }

        private UIElement BuildRightContent()
        {
            var grid = new Grid { Margin = new Thickness(18, 14, 18, 12) };
            grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // Dirty banner
            grid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) }); // Tab content
            grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // Footer

            // Dirty Banner
            _dirtyBanner = new Border { CornerRadius = new CornerRadius(10), Padding = new Thickness(12, 8, 12, 8), Margin = new Thickness(0, 0, 0, 12), BorderThickness = new Thickness(1), Visibility = Visibility.Collapsed };
            _dirtyBanner.SetResourceReference(Border.BackgroundProperty, "PillWarnBg");
            _dirtyBanner.SetResourceReference(Border.BorderBrushProperty, "StatusWarn");
            var dg = new Grid();
            dg.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            dg.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            var tbDirty = new TextBlock { Text = I18n.T("⚠ 配置已修改，重启 Relay 后新配置才会生效（无需关 NapCat）", "⚠ Config updated. Restart Relay to apply changes (NapCat stays running)."), VerticalAlignment = VerticalAlignment.Center, FontSize = 12 };
            tbDirty.SetResourceReference(TextBlock.ForegroundProperty, "StatusWarn");
            var btnDirtyRestart = CreateFlatButton(I18n.T("立即重启 Relay", "Restart Relay"), 6);
            btnDirtyRestart.Click += async (s, e) => await RestartRelayAsync();
            Grid.SetColumn(tbDirty, 0);
            Grid.SetColumn(btnDirtyRestart, 1);
            dg.Children.Add(tbDirty);
            dg.Children.Add(btnDirtyRestart);
            _dirtyBanner.Child = dg;
            Grid.SetRow(_dirtyBanner, 0);
            grid.Children.Add(_dirtyBanner);

            // Tab host
            var tabHost = new Grid();
            _tabViews["overview"] = BuildOverviewTab();
            _tabViews["deps"] = BuildDepsTab();
            _tabViews["protocol"] = BuildProtocolTab();
            _tabViews["logs"] = BuildLogsTab();
            foreach (UIElement v in _tabViews.Values) tabHost.Children.Add(v);
            Grid.SetRow(tabHost, 1);
            grid.Children.Add(tabHost);

            // Footer
            var footer = new Border { Margin = new Thickness(0, 12, 0, 0), Padding = new Thickness(0, 10, 0, 0), BorderThickness = new Thickness(0, 1, 0, 0) };
            footer.SetResourceReference(Border.BorderBrushProperty, "BorderMain");
            var fg = new Grid();
            fg.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            fg.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            _tbFooterStatus = new TextBlock { Text = I18n.T("正在执行本地依赖自检…", "Running local dependency check..."), FontSize = 12, VerticalAlignment = VerticalAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis };
            _tbFooterStatus.SetResourceReference(TextBlock.ForegroundProperty, "FgSub");

            var fBtns = new StackPanel { Orientation = Orientation.Horizontal };
            var btnOpenDir = CreateFlatButton(I18n.T("打开目录", "Open Folder"), 6);
            btnOpenDir.Margin = new Thickness(0, 0, 6, 0);
            btnOpenDir.Click += (s, e) => OpenPathInShell(_store.RootDir);
            var btnExit = CreateDangerButton(I18n.T("退出程序", "Exit"));
            btnExit.Padding = new Thickness(12, 5, 12, 5);
            btnExit.Click += async (s, e) => await ExitApplicationAsync();
            fBtns.Children.Add(btnOpenDir);
            fBtns.Children.Add(btnExit);

            Grid.SetColumn(_tbFooterStatus, 0);
            Grid.SetColumn(fBtns, 1);
            fg.Children.Add(_tbFooterStatus);
            fg.Children.Add(fBtns);
            footer.Child = fg;

            Grid.SetRow(footer, 2);
            grid.Children.Add(footer);
            return grid;
        }

        private UIElement BuildOverviewTab()
        {
            var scroll = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
            var stack = new StackPanel();

            // 1. Hero card
            var hero = new Border { CornerRadius = new CornerRadius(14), Padding = new Thickness(16), BorderThickness = new Thickness(1), Margin = new Thickness(0, 0, 0, 14) };
            hero.SetResourceReference(Border.BackgroundProperty, "BgHero");
            hero.SetResourceReference(Border.BorderBrushProperty, "BorderMain");
            var hg = new Grid();
            hg.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            hg.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            var hLeft = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            var hTitleRow = new WrapPanel { Orientation = Orientation.Horizontal };
            _tbHeroTitle = new TextBlock { Text = I18n.T("待机中 · 正在自检本地依赖", "Idle · Checking local dependencies"), FontSize = 16, FontWeight = FontWeights.Bold, Margin = new Thickness(0, 0, 10, 0) };
            _tbHeroTitle.SetResourceReference(TextBlock.ForegroundProperty, "FgMain");
            _heroBadge = new Border { CornerRadius = new CornerRadius(10), Padding = new Thickness(9, 2, 9, 2), VerticalAlignment = VerticalAlignment.Center };
            _heroBadge.SetResourceReference(Border.BackgroundProperty, "PillIdleBg");
            _tbHeroBadge = new TextBlock { Text = I18n.T("● 等待启动", "● Waiting"), FontSize = 11.5, FontWeight = FontWeights.SemiBold };
            _tbHeroBadge.SetResourceReference(TextBlock.ForegroundProperty, "StatusIdle");
            _heroBadge.Child = _tbHeroBadge;
            hTitleRow.Children.Add(_tbHeroTitle);
            hTitleRow.Children.Add(_heroBadge);

            _tbHeroSub = new TextBlock { Text = I18n.T("打开时不自动启动后台进程，确认全部绿灯后一键托管；NapCat 与 Relay 默认无黑窗运行。", "Services stay idle on open unless auto-start is enabled. NapCat and Relay run silently without console windows."), FontSize = 12, Margin = new Thickness(0, 6, 0, 0), TextWrapping = TextWrapping.Wrap };
            _tbHeroSub.SetResourceReference(TextBlock.ForegroundProperty, "FgSub");
            hLeft.Children.Add(hTitleRow);
            hLeft.Children.Add(_tbHeroSub);

            var hBtns = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(12, 0, 0, 0) };
            _btnStartAll = CreatePrimaryButton(I18n.T("▶ 一键启动", "▶ Start All"));
            _btnStartAll.IsEnabled = false;
            _btnStartAll.Margin = new Thickness(0, 0, 8, 0);
            _btnStartAll.Click += async (s, e) => await StartAllAsync();
            _btnStopAll = CreateDangerButton(I18n.T("停止全部", "Stop All"));
            _btnStopAll.Click += async (s, e) => await StopAllAsync();
            hBtns.Children.Add(_btnStartAll);
            hBtns.Children.Add(_btnStopAll);

            Grid.SetColumn(hLeft, 0);
            Grid.SetColumn(hBtns, 1);
            hg.Children.Add(hLeft);
            hg.Children.Add(hBtns);
            hero.Child = hg;
            stack.Children.Add(hero);

            // 2. Two Service Cards
            var twoCol = new Grid { Margin = new Thickness(0, 0, 0, 14) };
            twoCol.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            twoCol.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(12) });
            twoCol.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            // Left: Protocol Card
            var pCard = CreateCard();
            var pStack = new StackPanel();
            var pHead = new DockPanel { Margin = new Thickness(0, 0, 0, 8) };
            _protoPill = new Border { CornerRadius = new CornerRadius(9), Padding = new Thickness(8, 2, 8, 2) };
            _protoPill.SetResourceReference(Border.BackgroundProperty, "PillIdleBg");
            _tbProtoPill = new TextBlock { Text = I18n.T("未启动", "Stopped"), FontSize = 11.5, FontWeight = FontWeights.Medium };
            _tbProtoPill.SetResourceReference(TextBlock.ForegroundProperty, "StatusIdle");
            _protoPill.Child = _tbProtoPill;
            DockPanel.SetDock(_protoPill, Dock.Right);
            pHead.Children.Add(_protoPill);

            var pTitleRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            _protoDot = new Ellipse { Width = 9, Height = 9, Margin = new Thickness(0, 0, 8, 0) };
            _protoDot.SetResourceReference(Ellipse.FillProperty, "StatusIdle");
            _tbProtoCardTitle = new TextBlock { Text = I18n.T("协议端 · NapCat", "Protocol · NapCat"), FontSize = 14, FontWeight = FontWeights.SemiBold };
            _tbProtoCardTitle.SetResourceReference(TextBlock.ForegroundProperty, "FgMain");
            pTitleRow.Children.Add(_protoDot);
            pTitleRow.Children.Add(_tbProtoCardTitle);
            pHead.Children.Add(pTitleRow);

            _tbProtoAddr = new TextBlock { Text = I18n.T("地址：", "Endpoint: ") + "ws://127.0.0.1:3001", FontSize = 12, FontFamily = new FontFamily("Consolas"), Margin = new Thickness(0, 0, 0, 3) };
            _tbProtoAddr.SetResourceReference(TextBlock.ForegroundProperty, "FgSub");
            _tbProtoMeta = new TextBlock { Text = I18n.T("等待手动启动（无黑窗托管）", "Idle (silent managed mode)"), FontSize = 12, Margin = new Thickness(0, 0, 0, 10), TextWrapping = TextWrapping.Wrap };
            _tbProtoMeta.SetResourceReference(TextBlock.ForegroundProperty, "FgMuted");

            var pBtns = new WrapPanel { Orientation = Orientation.Horizontal };
            _btnStartProto = CreateFlatButton(I18n.T("启动协议端", "Start Protocol"), 6);
            _btnStartProto.Margin = new Thickness(0, 0, 6, 6);
            _btnStartProto.Click += async (s, e) => await StartProtocolOnlyAsync();
            _btnStopProto = CreateFlatButton(I18n.T("停止", "Stop"), 6);
            _btnStopProto.Margin = new Thickness(0, 0, 6, 6);
            _btnStopProto.Click += async (s, e) => await StopProtocolOnlyAsync();
            _btnOpenWebUi = CreateFlatButton(I18n.T("打开 WebUI", "Open WebUI"), 6);
            _btnOpenWebUi.Margin = new Thickness(0, 0, 6, 6);
            _btnOpenWebUi.Click += (s, e) => OpenProtocolWebUi();
            _btnQrScan = CreateFlatButton(I18n.T("独立终端扫码", "QR Console"), 6);
            _btnQrScan.Margin = new Thickness(0, 0, 6, 6);
            _btnQrScan.Click += async (s, e) => await OpenNapCatQrConsoleAsync();
            pBtns.Children.Add(_btnStartProto);
            pBtns.Children.Add(_btnStopProto);
            pBtns.Children.Add(_btnOpenWebUi);
            pBtns.Children.Add(_btnQrScan);

            pStack.Children.Add(pHead);
            pStack.Children.Add(_tbProtoAddr);
            pStack.Children.Add(_tbProtoMeta);
            pStack.Children.Add(pBtns);
            pCard.Child = pStack;
            Grid.SetColumn(pCard, 0);
            twoCol.Children.Add(pCard);

            // Right: Relay Card
            var rCard = CreateCard();
            var rStack = new StackPanel();
            var rHead = new DockPanel { Margin = new Thickness(0, 0, 0, 8) };
            _relayPill = new Border { CornerRadius = new CornerRadius(9), Padding = new Thickness(8, 2, 8, 2) };
            _relayPill.SetResourceReference(Border.BackgroundProperty, "PillIdleBg");
            _tbRelayPill = new TextBlock { Text = I18n.T("未运行", "Stopped"), FontSize = 11.5, FontWeight = FontWeights.Medium };
            _tbRelayPill.SetResourceReference(TextBlock.ForegroundProperty, "StatusIdle");
            _relayPill.Child = _tbRelayPill;
            DockPanel.SetDock(_relayPill, Dock.Right);
            rHead.Children.Add(_relayPill);

            var rTitleRow = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            _relayDot = new Ellipse { Width = 9, Height = 9, Margin = new Thickness(0, 0, 8, 0) };
            _relayDot.SetResourceReference(Ellipse.FillProperty, "StatusIdle");
            var rTitle = new TextBlock { Text = I18n.T("YuanRelay 核心服务", "YuanRelay Core"), FontSize = 14, FontWeight = FontWeights.SemiBold };
            rTitle.SetResourceReference(TextBlock.ForegroundProperty, "FgMain");
            rTitleRow.Children.Add(_relayDot);
            rTitleRow.Children.Add(rTitle);
            rHead.Children.Add(rTitleRow);

            _tbRelayMeta = new TextBlock { Text = I18n.T("控制面 127.0.0.1:3101 待机", "Control API 127.0.0.1:3101 idle"), FontSize = 12, Margin = new Thickness(0, 0, 0, 3), TextWrapping = TextWrapping.Wrap };
            _tbRelayMeta.SetResourceReference(TextBlock.ForegroundProperty, "FgSub");
            var rSub = new TextBlock { Text = I18n.T("本子：data\\memory.json + profile.md 共用", "Notebook: shared data\\memory.json + profile.md"), FontSize = 12, Margin = new Thickness(0, 0, 0, 10) };
            rSub.SetResourceReference(TextBlock.ForegroundProperty, "FgMuted");

            var rBtns = new WrapPanel { Orientation = Orientation.Horizontal };
            _btnStartRelay = CreateFlatButton(I18n.T("启动 Relay", "Start Relay"), 6);
            _btnStartRelay.Margin = new Thickness(0, 0, 6, 6);
            _btnStartRelay.Click += async (s, e) => await StartRelayOnlyAsync();
            _btnStopRelay = CreateFlatButton(I18n.T("停止", "Stop"), 6);
            _btnStopRelay.Margin = new Thickness(0, 0, 6, 6);
            _btnStopRelay.Click += async (s, e) => await StopRelayOnlyAsync();
            _btnRestartRelay = CreateFlatButton(I18n.T("重启 Relay", "Restart Relay"), 6);
            _btnRestartRelay.Margin = new Thickness(0, 0, 6, 6);
            _btnRestartRelay.Click += async (s, e) => await RestartRelayAsync();
            rBtns.Children.Add(_btnStartRelay);
            rBtns.Children.Add(_btnStopRelay);
            rBtns.Children.Add(_btnRestartRelay);

            rStack.Children.Add(rHead);
            rStack.Children.Add(_tbRelayMeta);
            rStack.Children.Add(rSub);
            rStack.Children.Add(rBtns);
            rCard.Child = rStack;
            Grid.SetColumn(rCard, 2);
            twoCol.Children.Add(rCard);
            stack.Children.Add(twoCol);

            // 2.5a. Four Channels Overview Card
            var chCard = CreateCard();
            chCard.Margin = new Thickness(0, 0, 0, 14);
            var chStack = new StackPanel();
            var chHead = new DockPanel { Margin = new Thickness(0, 0, 0, 10) };
            var btnGoProto = CreateFlatButton(I18n.T("配置通道 →", "Configure →"), 5);
            btnGoProto.Click += (s, e) => SwitchTab("protocol");
            DockPanel.SetDock(btnGoProto, Dock.Right);
            chHead.Children.Add(btnGoProto);
            var chTitle = new TextBlock { Text = I18n.T("◈ 消息通道总览（4 通道）", "◈ Messaging Channels (4)"), FontSize = 14, FontWeight = FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center };
            chTitle.SetResourceReference(TextBlock.ForegroundProperty, "FgMain");
            chHead.Children.Add(chTitle);
            chStack.Children.Add(chHead);

            var chGrid = new Grid();
            string[,] chDefs = new string[,]
            {
                { "feishu", I18n.T("飞书 / Lark", "Feishu / Lark") },
                { "discord", "Discord" },
                { "onebot", "QQ OneBot" },
                { "telegram", "Telegram (Beta)" }
            };
            for (int i = 0; i < 4; i++)
            {
                if (i > 0) chGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(8) });
                chGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                string key = chDefs[i, 0];
                string label = chDefs[i, 1];
                var tile = CreateOverviewMiniTile(key, label, _ovChDots, _ovChPills, _ovChPillTexts, _ovChSubs, "protocol");
                Grid.SetColumn(tile, i * 2);
                chGrid.Children.Add(tile);
            }
            chStack.Children.Add(chGrid);
            chCard.Child = chStack;
            stack.Children.Add(chCard);

            // 2.5b. Five Harnesses Detection Card
            var engCard = CreateCard();
            engCard.Margin = new Thickness(0, 0, 0, 14);
            var engStack = new StackPanel();
            var engHead = new DockPanel { Margin = new Thickness(0, 0, 0, 10) };
            var btnGoDepsTop = CreateFlatButton(I18n.T("管理引擎 →", "Manage →"), 5);
            btnGoDepsTop.Click += (s, e) => SwitchTab("deps");
            DockPanel.SetDock(btnGoDepsTop, Dock.Right);
            engHead.Children.Add(btnGoDepsTop);
            var engTitle = new TextBlock { Text = I18n.T("◈ 本地 AI 引擎探测（5 家 Harness）", "◈ Local AI Engines (5 Harnesses)"), FontSize = 14, FontWeight = FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center };
            engTitle.SetResourceReference(TextBlock.ForegroundProperty, "FgMain");
            engHead.Children.Add(engTitle);
            engStack.Children.Add(engHead);

            var engGrid = new Grid();
            string[,] engDefs = new string[,]
            {
                { "claude", "Claude Code" },
                { "dsh", "DSH (ACP)" },
                { "agy", "Antigravity" },
                { "codex", "Codex CLI" },
                { "opencode", "OpenCode" }
            };
            for (int i = 0; i < 5; i++)
            {
                if (i > 0) engGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(8) });
                engGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                string key = engDefs[i, 0];
                string label = engDefs[i, 1];
                var tile = CreateOverviewMiniTile(key, label, _ovEngDots, _ovEngPills, _ovEngPillTexts, _ovEngSubs, "deps");
                Grid.SetColumn(tile, i * 2);
                engGrid.Children.Add(tile);
            }
            engStack.Children.Add(engGrid);
            engStack.Children.Add(BuildDesktopEntry());
            engCard.Child = engStack;
            stack.Children.Add(engCard);

            // 3. Xiao Yuan Dispatcher Engine & Model Card
            var dCard = CreateCard();
            dCard.Margin = new Thickness(0, 0, 0, 14);
            var dStack = new StackPanel();

            var dHead = new DockPanel { Margin = new Thickness(0, 0, 0, 10) };
            _chkDispatchEnabled = new CheckBox
            {
                Content = I18n.T("启用自然语言前台总台（关 = 纯 / 指令模式）", "Enable NL Dispatcher (Off = pure / command mode)"),
                FontSize = 12,
                VerticalAlignment = VerticalAlignment.Center
            };
            _chkDispatchEnabled.SetResourceReference(CheckBox.ForegroundProperty, "FgSub");
            _chkDispatchEnabled.Checked += async (s, e) => await OnDispatchEnabledToggledAsync(true);
            _chkDispatchEnabled.Unchecked += async (s, e) => await OnDispatchEnabledToggledAsync(false);
            DockPanel.SetDock(_chkDispatchEnabled, Dock.Right);
            dHead.Children.Add(_chkDispatchEnabled);
            var dTitle = new TextBlock { Text = I18n.T("◈ 自然语言前台引擎与模型", "◈ Dispatcher Engine & Model"), FontSize = 14, FontWeight = FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center };
            dTitle.SetResourceReference(TextBlock.ForegroundProperty, "FgMain");
            dHead.Children.Add(dTitle);

            _pnlEngineControls = new WrapPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };

            var segWrap = new Border { CornerRadius = new CornerRadius(9), Padding = new Thickness(3), BorderThickness = new Thickness(1), Margin = new Thickness(0, 0, 10, 6) };
            segWrap.SetResourceReference(Border.BackgroundProperty, "BgCard2");
            segWrap.SetResourceReference(Border.BorderBrushProperty, "BorderMain");
            var segRow = new StackPanel { Orientation = Orientation.Horizontal };
            _btnEngCc = CreateFlatButton("Claude Code (cc)", 6);
            _btnEngCc.BorderThickness = new Thickness(0);
            _btnEngCc.Click += (s, e) => SelectHarnessUi("cc");
            _btnEngAgy = CreateFlatButton("Antigravity (agy · Gemini)", 6);
            _btnEngAgy.BorderThickness = new Thickness(0);
            _btnEngAgy.Margin = new Thickness(3, 0, 0, 0);
            _btnEngAgy.Click += (s, e) => SelectHarnessUi("agy");
            segRow.Children.Add(_btnEngCc);
            segRow.Children.Add(_btnEngAgy);
            segWrap.Child = segRow;

            _cmbAgyModel = new ComboBox
            {
                IsEditable = true,
                MinWidth = 260,
                Height = 32,
                VerticalContentAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 0, 8, 6),
                FontSize = 12.5
            };
            StyleComboBox(_cmbAgyModel);

            _btnRefreshModels = CreateFlatButton(I18n.T("刷新模型", "Refresh"), 6);
            _btnRefreshModels.Margin = new Thickness(0, 0, 8, 6);
            _btnRefreshModels.Click += async (s, e) =>
            {
                if (_selectedHarness == "agy") await RefreshAgyModelsAsync(true);
                else RefreshCcModels(true);
            };

            _cmbCcModel = new ComboBox
            {
                IsEditable = false,
                MinWidth = 230,
                Height = 32,
                VerticalContentAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 0, 8, 6),
                FontSize = 12.5,
                ToolTip = I18n.T("从本机 Claude Code 全局配置（settings.json）自动读取的可用模型", "Models discovered from local Claude Code settings.json")
            };
            StyleComboBox(_cmbCcModel);

            _cmbCcEffort = new ComboBox
            {
                IsEditable = false,
                Width = 118,
                Height = 32,
                VerticalContentAlignment = VerticalAlignment.Center,
                Margin = new Thickness(0, 0, 8, 6),
                FontSize = 12.5,
                ToolTip = I18n.T("CC 前台推理强度（--effort）", "Claude Code reasoning effort (--effort)")
            };
            StyleComboBox(_cmbCcEffort);
            _cmbCcEffort.Items.Add(I18n.T("low · 低", "low"));
            _cmbCcEffort.Items.Add(I18n.T("medium · 中", "medium"));
            _cmbCcEffort.Items.Add(I18n.T("high · 高", "high"));
            _cmbCcEffort.SelectedIndex = 1;

            _btnSaveEngine = CreatePrimaryButton(I18n.T("保存引擎", "Save Engine"));
            _btnSaveEngine.Padding = new Thickness(14, 6, 14, 6);
            _btnSaveEngine.Margin = new Thickness(0, 0, 0, 6);
            _btnSaveEngine.Click += async (s, e) => await SaveDispatchEngineAsync();

            _pnlEngineControls.Children.Add(segWrap);
            _pnlEngineControls.Children.Add(_cmbCcModel);
            _pnlEngineControls.Children.Add(_cmbCcEffort);
            _pnlEngineControls.Children.Add(_cmbAgyModel);
            _pnlEngineControls.Children.Add(_btnRefreshModels);
            _pnlEngineControls.Children.Add(_btnSaveEngine);

            _tbPureCmdHint = new TextBlock
            {
                Text = I18n.T(
                    "当前为纯 / 指令高效模式：未绑定会话时零模型消耗，直接用 /h /u /new 管理 cc / dsh / agy / codex / opencode；依赖自检仅需五家引擎至少 1 家就绪即可启动。",
                    "Pure / command mode: zero dispatcher model usage. Use /h, /u, /new directly across cc / dsh / agy / codex / opencode. Only 1 ready engine is required."),
                FontSize = 12,
                TextWrapping = TextWrapping.Wrap,
                Visibility = Visibility.Collapsed
            };
            _tbPureCmdHint.SetResourceReference(TextBlock.ForegroundProperty, "FgMuted");

            var quickDocRow = new WrapPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 6, 0, 0) };
            var btnEditPersona = CreateFlatButton(I18n.T("编辑人设 (persona.md)", "Edit Persona (persona.md)"), 6);
            btnEditPersona.Margin = new Thickness(0, 0, 8, 0);
            btnEditPersona.ToolTip = I18n.T("打开或创建 data\\persona.md（首次自动从 dispatch\\persona.example.md 复制模板，仅影响前台称呼与语气）", "Open or create data\\persona.md (custom dispatcher tone & style; never overwritten on upgrades)");
            btnEditPersona.Click += (s, e) => OpenOrCreateUserDoc("persona.md");

            var btnEditProfile = CreateFlatButton(I18n.T("编辑档案 (profile.md)", "Edit Profile (profile.md)"), 6);
            btnEditProfile.ToolTip = I18n.T("打开或创建 data\\profile.md（存放前台长期记住的个人背景信息，模型只读）", "Open or create data\\profile.md (read-only personal context for dispatcher)");
            btnEditProfile.Click += (s, e) => OpenOrCreateUserDoc("profile.md");

            quickDocRow.Children.Add(btnEditPersona);
            quickDocRow.Children.Add(btnEditProfile);

            dStack.Children.Add(dHead);
            dStack.Children.Add(_pnlEngineControls);
            dStack.Children.Add(_tbPureCmdHint);
            dStack.Children.Add(quickDocRow);
            dCard.Child = dStack;
            stack.Children.Add(dCard);

            // 4. Quick Deps Summary Strip
            var strip = new Border { CornerRadius = new CornerRadius(10), Padding = new Thickness(14, 10, 14, 10), BorderThickness = new Thickness(1) };
            strip.SetResourceReference(Border.BackgroundProperty, "BgCard2");
            strip.SetResourceReference(Border.BorderBrushProperty, "BorderSoft");
            var sg = new Grid();
            sg.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            sg.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            _tbQuickDepsSummary = new TextBlock { Text = I18n.T("本地依赖自检进行中…", "Checking local dependencies..."), FontSize = 12.5, VerticalAlignment = VerticalAlignment.Center };
            _tbQuickDepsSummary.SetResourceReference(TextBlock.ForegroundProperty, "FgSub");
            var btnGoDeps = CreateFlatButton(I18n.T("查看全部依赖 →", "View All →"), 6);
            btnGoDeps.Click += (s, e) => SwitchTab("deps");
            Grid.SetColumn(_tbQuickDepsSummary, 0);
            Grid.SetColumn(btnGoDeps, 1);
            sg.Children.Add(_tbQuickDepsSummary);
            sg.Children.Add(btnGoDeps);
            strip.Child = sg;
            stack.Children.Add(strip);

            scroll.Content = stack;
            return scroll;
        }

        private UIElement BuildDepsTab()
        {
            var grid = new Grid();
            grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            grid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });

            var topBar = new DockPanel { Margin = new Thickness(0, 0, 0, 12) };
            var btns = new WrapPanel { Orientation = Orientation.Horizontal };
            DockPanel.SetDock(btns, Dock.Right);

            _btnRecheck = CreateFlatButton(I18n.T("重新自检", "Recheck"), 6);
            _btnRecheck.Margin = new Thickness(0, 0, 6, 0);
            _btnRecheck.Click += async (s, e) => await RunSelfCheckAsync();

            _btnClearLock = CreateFlatButton(I18n.T("清理残留锁", "Clear Lock"), 6);
            _btnClearLock.Margin = new Thickness(0, 0, 6, 0);
            _btnClearLock.IsEnabled = false;
            _btnClearLock.Click += async (s, e) => await ClearStaleLockAsync();

            var btnOpenCfg = CreateFlatButton(I18n.T("打开 config.json", "Open config.json"), 6);
            btnOpenCfg.Margin = new Thickness(0, 0, 6, 0);
            btnOpenCfg.Click += (s, e) => OpenPathInShell(_store.ConfigPath);

            var btnSetup = CreateFlatButton(I18n.T("初始化向导", "Setup Wizard"), 6);
            btnSetup.Click += (s, e) => LaunchSetupWizard();

            btns.Children.Add(_btnRecheck);
            btns.Children.Add(_btnClearLock);
            btns.Children.Add(btnOpenCfg);
            btns.Children.Add(btnSetup);
            topBar.Children.Add(btns);

            var headStack = new StackPanel();
            var t1 = new TextBlock { Text = I18n.T("本地依赖自检（定点探测 · 零全盘扫描）", "Local Dependencies (Targeted Probe · Zero Disk Scan)"), FontSize = 15, FontWeight = FontWeights.SemiBold };
            t1.SetResourceReference(TextBlock.ForegroundProperty, "FgMain");
            var t2 = new TextBlock { Text = I18n.T("每一项均支持手动指定路径，改写 config.json 前自动备份 .bak。", "Every item supports manual path selection. Auto-backs up config.json.bak before writes."), FontSize = 12, Margin = new Thickness(0, 3, 0, 0) };
            t2.SetResourceReference(TextBlock.ForegroundProperty, "FgMuted");
            headStack.Children.Add(t1);
            headStack.Children.Add(t2);
            topBar.Children.Add(headStack);

            Grid.SetRow(topBar, 0);
            grid.Children.Add(topBar);

            var scroll = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
            _depsListPanel = new StackPanel();
            scroll.Content = _depsListPanel;
            Grid.SetRow(scroll, 1);
            grid.Children.Add(scroll);
            return grid;
        }

        private UIElement BuildProtocolTab()
        {
            var scroll = new ScrollViewer { VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
            var stack = new StackPanel();

            var t1 = new TextBlock { Text = I18n.T("OneBot v11 WebSocket 协议端", "OneBot v11 WebSocket Protocol"), FontSize = 15, FontWeight = FontWeights.SemiBold };
            t1.SetResourceReference(TextBlock.ForegroundProperty, "FgMain");
            var t2 = new TextBlock { Text = I18n.T("内置 NapCat / SnowLuma 预设，也支持自定义任意 OneBot v11 WebSocket 接入软件。", "Built-in NapCat / SnowLuma presets, plus custom OneBot v11 WebSocket support."), FontSize = 12, Margin = new Thickness(0, 3, 0, 12) };
            t2.SetResourceReference(TextBlock.ForegroundProperty, "FgMuted");
            stack.Children.Add(t1);
            stack.Children.Add(t2);

            // 3 Preset Cards
            var pGrid = new Grid { Margin = new Thickness(0, 0, 0, 14) };
            pGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            pGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(10) });
            pGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            pGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(10) });
            pGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            Border c1 = CreatePresetCard("napcat", "NapCat", I18n.T("默认主力", "Recommended"), I18n.T("无黑窗静默托管 node.exe index.js，需要登录时可随时点独立终端扫码。", "Silent managed node.exe index.js; open QR console anytime to sign in."));
            Border c2 = CreatePresetCard("snowluma", "SnowLuma", I18n.T("QQ 注入备胎", "QQ Injection"), I18n.T("先登录 QQ 并注入 SnowLuma，检测到目标端口就绪即可启动 Relay。", "Sign in QQ and inject SnowLuma; starts Relay once target port is open."));
            Border c3 = CreatePresetCard("custom", I18n.T("自定义 OneBot WS", "Custom OneBot WS"), I18n.T("任意 WS 软件", "Any WS App"), I18n.T("兼容 LLOneBot / Lagrange 等，支持纯端口监听或自定义托管命令。", "Works with LLOneBot, Lagrange, etc. Supports port watch or custom command."));
            Grid.SetColumn(c1, 0);
            Grid.SetColumn(c2, 2);
            Grid.SetColumn(c3, 4);
            pGrid.Children.Add(c1);
            pGrid.Children.Add(c2);
            pGrid.Children.Add(c3);
            stack.Children.Add(pGrid);

            // Common WS Settings Card
            var cfgCard = CreateCard();
            var cStack = new StackPanel();

            var row1 = new Grid { Margin = new Thickness(0, 0, 0, 12) };
            row1.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            row1.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(14) });
            row1.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

            var urlWrap = new StackPanel();
            var lblUrl = new TextBlock { Text = I18n.T("WebSocket 地址与端口", "WebSocket Endpoint"), FontSize = 12, Margin = new Thickness(0, 0, 0, 5) };
            lblUrl.SetResourceReference(TextBlock.ForegroundProperty, "FgSub");
            _txtWsUrl = CreateTextBox();
            _txtWsUrl.FontFamily = new FontFamily("Consolas");
            urlWrap.Children.Add(lblUrl);
            urlWrap.Children.Add(_txtWsUrl);
            Grid.SetColumn(urlWrap, 0);
            row1.Children.Add(urlWrap);

            var tokWrap = new StackPanel();
            var lblTok = new TextBlock { Text = I18n.T("Access Token（默认脱敏）", "Access Token (Masked)"), FontSize = 12, Margin = new Thickness(0, 0, 0, 5) };
            lblTok.SetResourceReference(TextBlock.ForegroundProperty, "FgSub");
            var tokRow = new DockPanel();
            _chkShowToken = new CheckBox { Content = I18n.T("显示", "Show"), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(8, 0, 0, 0), FontSize = 12 };
            _chkShowToken.SetResourceReference(CheckBox.ForegroundProperty, "FgSub");
            _chkShowToken.Checked += (s, e) => SyncTokenVisibility(true);
            _chkShowToken.Unchecked += (s, e) => SyncTokenVisibility(false);
            DockPanel.SetDock(_chkShowToken, Dock.Right);
            tokRow.Children.Add(_chkShowToken);

            var tokHost = new Grid();
            _pwdToken = new PasswordBox { Padding = new Thickness(8, 6, 8, 6), FontFamily = new FontFamily("Consolas"), BorderThickness = new Thickness(1) };
            _pwdToken.SetResourceReference(PasswordBox.BackgroundProperty, "BgCard2");
            _pwdToken.SetResourceReference(PasswordBox.ForegroundProperty, "FgMain");
            _pwdToken.SetResourceReference(PasswordBox.BorderBrushProperty, "BorderMain");
            _pwdToken.SetResourceReference(PasswordBox.CaretBrushProperty, "FgMain");
            _txtTokenPlain = CreateTextBox();
            _txtTokenPlain.FontFamily = new FontFamily("Consolas");
            _txtTokenPlain.Visibility = Visibility.Collapsed;
            tokHost.Children.Add(_pwdToken);
            tokHost.Children.Add(_txtTokenPlain);
            tokRow.Children.Add(tokHost);

            tokWrap.Children.Add(lblTok);
            tokWrap.Children.Add(tokRow);
            Grid.SetColumn(tokWrap, 2);
            row1.Children.Add(tokWrap);
            cStack.Children.Add(row1);

            // Dynamic preset sub-panel
            var subCard = new Border { CornerRadius = new CornerRadius(10), Padding = new Thickness(12), BorderThickness = new Thickness(1), Margin = new Thickness(0, 0, 0, 12) };
            subCard.SetResourceReference(Border.BackgroundProperty, "BgCard2");
            subCard.SetResourceReference(Border.BorderBrushProperty, "BorderSoft");
            var subHost = new Grid();

            // NapCat sub
            _pnlNapCatCfg = new StackPanel();
            var ncRow = new DockPanel { Margin = new Thickness(0, 0, 0, 8) };
            var btnBrowseNc = CreateFlatButton(I18n.T("选择目录…", "Browse..."), 6);
            btnBrowseNc.Margin = new Thickness(8, 0, 0, 0);
            btnBrowseNc.Click += async (s, e) => await BrowseNapCatDirAsync();
            DockPanel.SetDock(btnBrowseNc, Dock.Right);
            ncRow.Children.Add(btnBrowseNc);
            var lblNc = new TextBlock { Text = I18n.T("NapCat 目录：", "NapCat Dir: "), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 6, 0), FontSize = 12.5 };
            lblNc.SetResourceReference(TextBlock.ForegroundProperty, "FgSub");
            DockPanel.SetDock(lblNc, Dock.Left);
            ncRow.Children.Add(lblNc);
            _txtNapCatDir = CreateTextBox();
            _txtNapCatDir.FontFamily = new FontFamily("Consolas");
            ncRow.Children.Add(_txtNapCatDir);

            var ncOpts = new WrapPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 0, 10) };
            _chkNapCatSilent = new CheckBox { Content = I18n.T("默认无黑窗静默托管（日志直显在「实时控制台」，推荐）", "Run silently without console (logs stream to Live Console)"), VerticalAlignment = VerticalAlignment.Center, FontSize = 12, Margin = new Thickness(0, 0, 10, 4) };
            _chkNapCatSilent.SetResourceReference(CheckBox.ForegroundProperty, "FgSub");
            var btnNcWebUi = CreateFlatButton(I18n.T("打开 WebUI", "Open WebUI"), 6);
            btnNcWebUi.Margin = new Thickness(0, 0, 6, 4);
            btnNcWebUi.Click += (s, e) => OpenProtocolWebUi();
            var btnNcQr = CreateFlatButton(I18n.T("独立终端扫码", "QR Console"), 6);
            btnNcQr.Margin = new Thickness(0, 0, 0, 4);
            btnNcQr.Click += async (s, e) => await OpenNapCatQrConsoleAsync();
            ncOpts.Children.Add(_chkNapCatSilent);
            ncOpts.Children.Add(btnNcWebUi);
            ncOpts.Children.Add(btnNcQr);

            // NapCat Login Mode (3-way)
            var lblLoginMode = new TextBlock { Text = I18n.T("账号登录方式：", "Account Sign-in Mode:"), FontSize = 12, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 5) };
            lblLoginMode.SetResourceReference(TextBlock.ForegroundProperty, "FgMain");
            var loginRow = new WrapPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 0, 6) };
            _rbNcLoginManual = new RadioButton { GroupName = "NcLoginMode", Content = I18n.T("手动登录（不传 -q，在 WebUI 选号/扫码）", "Manual (sign in via WebUI / QR)"), Margin = new Thickness(0, 0, 14, 4), FontSize = 12 };
            _rbNcLoginManual.SetResourceReference(RadioButton.ForegroundProperty, "FgSub");
            _rbNcLoginLast = new RadioButton { GroupName = "NcLoginMode", Content = I18n.T("自动登录上次成功 QQ（尚无记录）", "Auto sign-in last QQ (none)"), Margin = new Thickness(0, 0, 6, 4), FontSize = 12 };
            _rbNcLoginLast.SetResourceReference(RadioButton.ForegroundProperty, "FgSub");
            _btnNcClearLast = CreateFlatButton(I18n.T("清除记忆", "Clear"), 5);
            _btnNcClearLast.Padding = new Thickness(7, 2, 7, 2);
            _btnNcClearLast.FontSize = 11;
            _btnNcClearLast.Margin = new Thickness(0, 0, 14, 4);
            _btnNcClearLast.Click += (s, e) => ClearLastLoginUin();
            _rbNcLoginFixed = new RadioButton { GroupName = "NcLoginMode", Content = I18n.T("固定指定 QQ：", "Fixed QQ:"), Margin = new Thickness(0, 0, 6, 4), FontSize = 12, VerticalAlignment = VerticalAlignment.Center };
            _rbNcLoginFixed.SetResourceReference(RadioButton.ForegroundProperty, "FgSub");
            _txtNcFixedUin = CreateTextBox();
            _txtNcFixedUin.Width = 130;
            _txtNcFixedUin.Padding = new Thickness(6, 3, 6, 3);
            _txtNcFixedUin.FontFamily = new FontFamily("Consolas");
            _txtNcFixedUin.ToolTip = I18n.T("填写固定快速登录的 QQ 号（纯数字，仅在选「固定指定 QQ」时生效）", "Numeric QQ ID for quick login (when Fixed QQ is selected)");
            _txtNcFixedUin.Margin = new Thickness(0, 0, 6, 4);
            _rbNcLoginManual.Checked += (s, e) => RefreshNapCatLoginUi();
            _rbNcLoginLast.Checked += (s, e) => RefreshNapCatLoginUi();
            _rbNcLoginFixed.Checked += (s, e) => RefreshNapCatLoginUi();
            loginRow.Children.Add(_rbNcLoginManual);
            loginRow.Children.Add(_rbNcLoginLast);
            loginRow.Children.Add(_btnNcClearLast);
            loginRow.Children.Add(_rbNcLoginFixed);
            loginRow.Children.Add(_txtNcFixedUin);

            _pnlNcKnownUins = new WrapPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 0, 8) };

            // WebUI Auto-Open Policy (3-way)
            var lblWebUiMode = new TextBlock { Text = I18n.T("WebUI 自动弹出策略：", "WebUI Auto-Open Policy:"), FontSize = 12, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 5) };
            lblWebUiMode.SetResourceReference(TextBlock.ForegroundProperty, "FgMain");
            var webUiRow = new WrapPanel { Orientation = Orientation.Horizontal };
            _rbWebUiOnLogin = new RadioButton { GroupName = "NcWebUiMode", Content = I18n.T("仅需登录/扫码时自动打开（推荐）", "Only when login/QR required (recommended)"), Margin = new Thickness(0, 0, 14, 2), FontSize = 12 };
            _rbWebUiOnLogin.SetResourceReference(RadioButton.ForegroundProperty, "FgSub");
            _rbWebUiAlways = new RadioButton { GroupName = "NcWebUiMode", Content = I18n.T("每次启动协议端都自动打开", "Always on protocol start"), Margin = new Thickness(0, 0, 14, 2), FontSize = 12 };
            _rbWebUiAlways.SetResourceReference(RadioButton.ForegroundProperty, "FgSub");
            _rbWebUiNever = new RadioButton { GroupName = "NcWebUiMode", Content = I18n.T("从不自动打开（仅手动点按钮）", "Never (manual button only)"), FontSize = 12 };
            _rbWebUiNever.SetResourceReference(RadioButton.ForegroundProperty, "FgSub");
            webUiRow.Children.Add(_rbWebUiOnLogin);
            webUiRow.Children.Add(_rbWebUiAlways);
            webUiRow.Children.Add(_rbWebUiNever);

            _pnlNapCatCfg.Children.Add(ncRow);
            _pnlNapCatCfg.Children.Add(ncOpts);
            _pnlNapCatCfg.Children.Add(lblLoginMode);
            _pnlNapCatCfg.Children.Add(loginRow);
            _pnlNapCatCfg.Children.Add(_pnlNcKnownUins);
            _pnlNapCatCfg.Children.Add(lblWebUiMode);
            _pnlNapCatCfg.Children.Add(webUiRow);

            // SnowLuma sub
            _pnlSnowLumaCfg = new StackPanel { Visibility = Visibility.Collapsed };
            var slRow = new DockPanel { Margin = new Thickness(0, 0, 0, 6) };
            var btnOpenSl = CreateFlatButton(I18n.T("打开 SnowLuma", "Open SnowLuma"), 6);
            btnOpenSl.Margin = new Thickness(8, 0, 0, 0);
            btnOpenSl.Click += (s, e) =>
            {
                var r = _pm.OpenSnowLuma(_settings);
                SetStatus(r.Message);
                if (!r.Ok) MessageBox.Show(this, r.Message, I18n.T("打开 SnowLuma", "Open SnowLuma"), MessageBoxButton.OK, MessageBoxImage.Warning);
            };
            DockPanel.SetDock(btnOpenSl, Dock.Right);
            slRow.Children.Add(btnOpenSl);
            var btnBrowseSl = CreateFlatButton(I18n.T("选择目录…", "Browse..."), 6);
            btnBrowseSl.Margin = new Thickness(8, 0, 0, 0);
            btnBrowseSl.Click += async (s, e) => await BrowseSnowLumaDirAsync();
            DockPanel.SetDock(btnBrowseSl, Dock.Right);
            slRow.Children.Add(btnBrowseSl);
            var lblSl = new TextBlock { Text = I18n.T("SnowLuma 目录：", "SnowLuma Dir: "), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 6, 0), FontSize = 12.5 };
            lblSl.SetResourceReference(TextBlock.ForegroundProperty, "FgSub");
            DockPanel.SetDock(lblSl, Dock.Left);
            slRow.Children.Add(lblSl);
            _txtSnowLumaDir = CreateTextBox();
            _txtSnowLumaDir.FontFamily = new FontFamily("Consolas");
            slRow.Children.Add(_txtSnowLumaDir);
            var slTip = new TextBlock { Text = I18n.T("提示：请先登录 QQ 客户端并用 SnowLuma 注入，检测到端口监听后即可启动 Relay。", "Tip: Sign in QQ and inject SnowLuma first; start Relay once the WS port is open."), FontSize = 12 };
            slTip.SetResourceReference(TextBlock.ForegroundProperty, "FgMuted");
            _pnlSnowLumaCfg.Children.Add(slRow);
            _pnlSnowLumaCfg.Children.Add(slTip);

            // Custom sub
            _pnlCustomCfg = new StackPanel { Visibility = Visibility.Collapsed };
            var cmRadios = new StackPanel { Orientation = Orientation.Horizontal, Margin = new Thickness(0, 0, 0, 8) };
            _rbCustomExternal = new RadioButton { Content = I18n.T("仅监听目标端口（软件手动启动）", "Watch port only (external app)"), Margin = new Thickness(0, 0, 18, 0), FontSize = 12.5 };
            _rbCustomExternal.SetResourceReference(RadioButton.ForegroundProperty, "FgMain");
            _rbCustomManaged = new RadioButton { Content = I18n.T("由启动器托管启动程序", "Managed by launcher"), FontSize = 12.5 };
            _rbCustomManaged.SetResourceReference(RadioButton.ForegroundProperty, "FgMain");
            _rbCustomExternal.Checked += (s, e) => UpdateCustomManagedInputs();
            _rbCustomManaged.Checked += (s, e) => UpdateCustomManagedInputs();
            cmRadios.Children.Add(_rbCustomExternal);
            cmRadios.Children.Add(_rbCustomManaged);

            var cmRow = new Grid();
            cmRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(2, GridUnitType.Star) });
            cmRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            cmRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(10) });
            cmRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            _txtCustomExe = CreateTextBox();
            _txtCustomExe.ToolTip = I18n.T("可执行文件或脚本路径", "Executable or script path");
            var btnCustomBrowse = CreateFlatButton(I18n.T("浏览…", "Browse..."), 6);
            btnCustomBrowse.Margin = new Thickness(6, 0, 0, 0);
            btnCustomBrowse.Click += (s, e) => BrowseCustomExe();
            _txtCustomArgs = CreateTextBox();
            _txtCustomArgs.ToolTip = I18n.T("启动参数（可选）", "Arguments (optional)");
            Grid.SetColumn(_txtCustomExe, 0);
            Grid.SetColumn(btnCustomBrowse, 1);
            Grid.SetColumn(_txtCustomArgs, 3);
            cmRow.Children.Add(_txtCustomExe);
            cmRow.Children.Add(btnCustomBrowse);
            cmRow.Children.Add(_txtCustomArgs);

            _pnlCustomCfg.Children.Add(cmRadios);
            _pnlCustomCfg.Children.Add(cmRow);

            var cmWebRow = new DockPanel { Margin = new Thickness(0, 8, 0, 0) };
            var btnCustomWebUi = CreateFlatButton(I18n.T("打开 WebUI", "Open WebUI"), 6);
            btnCustomWebUi.Margin = new Thickness(8, 0, 0, 0);
            btnCustomWebUi.Click += (s, e) => OpenProtocolWebUi();
            DockPanel.SetDock(btnCustomWebUi, Dock.Right);
            cmWebRow.Children.Add(btnCustomWebUi);
            var lblCmWeb = new TextBlock { Text = I18n.T("WebUI 地址（可选）：", "WebUI URL (optional): "), VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 6, 0), FontSize = 12 };
            lblCmWeb.SetResourceReference(TextBlock.ForegroundProperty, "FgSub");
            DockPanel.SetDock(lblCmWeb, Dock.Left);
            cmWebRow.Children.Add(lblCmWeb);
            _txtCustomWebUiUrl = CreateTextBox();
            _txtCustomWebUiUrl.FontFamily = new FontFamily("Consolas");
            _txtCustomWebUiUrl.ToolTip = I18n.T("如 http://127.0.0.1:6099/webui（留空则不使用 WebUI 按钮）", "e.g. http://127.0.0.1:6099/webui (leave empty to hide WebUI)");
            cmWebRow.Children.Add(_txtCustomWebUiUrl);
            _pnlCustomCfg.Children.Add(cmWebRow);

            subHost.Children.Add(_pnlNapCatCfg);
            subHost.Children.Add(_pnlSnowLumaCfg);
            subHost.Children.Add(_pnlCustomCfg);
            subCard.Child = subHost;
            cStack.Children.Add(subCard);

            // Bottom action row
            var actRow = new DockPanel();
            var actBtns = new StackPanel { Orientation = Orientation.Horizontal };
            DockPanel.SetDock(actBtns, Dock.Right);
            _btnTestWs = CreateFlatButton(I18n.T("测试 WS 握手", "Test WS"), 6);
            _btnTestWs.Margin = new Thickness(0, 0, 8, 0);
            _btnTestWs.Click += async (s, e) => await TestWsConnectionAsync();
            var btnSaveProto = CreatePrimaryButton(I18n.T("保存协议端设置", "Save Protocol"));
            btnSaveProto.Padding = new Thickness(14, 6, 14, 6);
            btnSaveProto.Click += async (s, e) => await SaveProtocolSettingsAsync();
            actBtns.Children.Add(_btnTestWs);
            actBtns.Children.Add(btnSaveProto);
            actRow.Children.Add(actBtns);

            _tbWsTestResult = new TextBlock { Text = I18n.T("可随时验证端口连通性与 Token 是否匹配", "Verify port reachability and Access Token anytime"), FontSize = 12, VerticalAlignment = VerticalAlignment.Center, TextWrapping = TextWrapping.Wrap };
            _tbWsTestResult.SetResourceReference(TextBlock.ForegroundProperty, "FgMuted");
            actRow.Children.Add(_tbWsTestResult);
            cStack.Children.Add(actRow);

            cfgCard.Child = cStack;
            stack.Children.Add(cfgCard);

            // Multi-channel card: QQ OneBot toggle + Telegram / Discord / Feishu
            var chCard = CreateCard();
            chCard.Margin = new Thickness(0, 14, 0, 0);
            var chStack = new StackPanel();
            var chHead = new DockPanel { Margin = new Thickness(0, 0, 0, 8) };
            _chkOneBotEnabled = new CheckBox
            {
                Content = I18n.T("启用 QQ (OneBot)", "Enable QQ (OneBot)"),
                FontSize = 12,
                VerticalAlignment = VerticalAlignment.Center
            };
            _chkOneBotEnabled.SetResourceReference(CheckBox.ForegroundProperty, "FgSub");
            DockPanel.SetDock(_chkOneBotEnabled, Dock.Right);
            chHead.Children.Add(_chkOneBotEnabled);
            var chTitle = new TextBlock { Text = I18n.T("◈ 多通道配置（Telegram / Discord / 飞书 · 免公网 IP）", "◈ Multi-Channel Config (Telegram / Discord / Feishu · No Public IP)"), FontSize = 14, FontWeight = FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center };
            chTitle.SetResourceReference(TextBlock.ForegroundProperty, "FgMain");
            chHead.Children.Add(chTitle);
            chStack.Children.Add(chHead);

            var chHint = new TextBlock
            {
                Text = I18n.T(
                    "四个通道可任选 1 个或多个同时启用；关闭「启用 QQ (OneBot)」且启用其他通道时无需装 NapCat。首次不知自己 ID 可先留空白名单给 Bot 发一句话，在日志里直接复制。",
                    "Enable any 1 or more channels simultaneously. Disable QQ (OneBot) if you don't use NapCat. Leave allowlist blank on first message to copy your ID from logs."),
                FontSize = 11.5,
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0, 0, 0, 10)
            };
            chHint.SetResourceReference(TextBlock.ForegroundProperty, "FgMuted");
            chStack.Children.Add(chHint);

            // Telegram row
            _chkTgEnabled = new CheckBox { Content = I18n.T("Telegram（Beta · 长轮询）", "Telegram (Beta · Long Polling)"), FontSize = 12.5, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 6) };
            _chkTgEnabled.SetResourceReference(CheckBox.ForegroundProperty, "FgMain");
            chStack.Children.Add(_chkTgEnabled);
            var tgGrid = new Grid { Margin = new Thickness(18, 0, 0, 10) };
            tgGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(82) });
            tgGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            tgGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(88) });
            tgGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(180) });
            var lblTgTok = new TextBlock { Text = "Bot Token:", FontSize = 12, VerticalAlignment = VerticalAlignment.Center };
            lblTgTok.SetResourceReference(TextBlock.ForegroundProperty, "FgSub");
            _pwdTgToken = CreatePasswordBox();
            _pwdTgToken.Margin = new Thickness(0, 0, 10, 0);
            var lblTgUid = new TextBlock { Text = I18n.T("白名单 ID：", "Allow IDs: "), FontSize = 12, VerticalAlignment = VerticalAlignment.Center };
            lblTgUid.SetResourceReference(TextBlock.ForegroundProperty, "FgSub");
            _txtTgUsers = CreateTextBox();
            _txtTgUsers.ToolTip = I18n.T("Telegram 数字 userId（多个用逗号分隔）", "Telegram numeric userIds (comma-separated)");
            Grid.SetColumn(lblTgTok, 0); Grid.SetColumn(_pwdTgToken, 1); Grid.SetColumn(lblTgUid, 2); Grid.SetColumn(_txtTgUsers, 3);
            tgGrid.Children.Add(lblTgTok); tgGrid.Children.Add(_pwdTgToken); tgGrid.Children.Add(lblTgUid); tgGrid.Children.Add(_txtTgUsers);
            chStack.Children.Add(tgGrid);

            // Discord row
            _chkDcEnabled = new CheckBox { Content = I18n.T("Discord（Gateway v10 · 需开启 MESSAGE CONTENT INTENT）", "Discord (Gateway v10 · Requires MESSAGE CONTENT INTENT)"), FontSize = 12.5, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 6) };
            _chkDcEnabled.SetResourceReference(CheckBox.ForegroundProperty, "FgMain");
            chStack.Children.Add(_chkDcEnabled);
            var dcGrid = new Grid { Margin = new Thickness(18, 0, 0, 10) };
            dcGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(82) });
            dcGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            dcGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(88) });
            dcGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(180) });
            var lblDcTok = new TextBlock { Text = "Bot Token:", FontSize = 12, VerticalAlignment = VerticalAlignment.Center };
            lblDcTok.SetResourceReference(TextBlock.ForegroundProperty, "FgSub");
            _pwdDcToken = CreatePasswordBox();
            _pwdDcToken.Margin = new Thickness(0, 0, 10, 0);
            var lblDcUid = new TextBlock { Text = I18n.T("白名单 ID：", "Allow IDs: "), FontSize = 12, VerticalAlignment = VerticalAlignment.Center };
            lblDcUid.SetResourceReference(TextBlock.ForegroundProperty, "FgSub");
            _txtDcUsers = CreateTextBox();
            _txtDcUsers.ToolTip = I18n.T("Discord 数字 userId（多个用逗号分隔）", "Discord numeric userIds (comma-separated)");
            Grid.SetColumn(lblDcTok, 0); Grid.SetColumn(_pwdDcToken, 1); Grid.SetColumn(lblDcUid, 2); Grid.SetColumn(_txtDcUsers, 3);
            dcGrid.Children.Add(lblDcTok); dcGrid.Children.Add(_pwdDcToken); dcGrid.Children.Add(lblDcUid); dcGrid.Children.Add(_txtDcUsers);
            chStack.Children.Add(dcGrid);

            // Feishu row
            _chkFsEnabled = new CheckBox { Content = I18n.T("飞书 / Lark（国内直连长连接 · 免代理零封号）", "Feishu / Lark (Official WebSocket · Direct & Safe)"), FontSize = 12.5, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 6) };
            _chkFsEnabled.SetResourceReference(CheckBox.ForegroundProperty, "FgMain");
            chStack.Children.Add(_chkFsEnabled);
            var fsGrid = new Grid { Margin = new Thickness(18, 0, 0, 10) };
            fsGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(82) });
            fsGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            fsGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(88) });
            fsGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            var lblFsId = new TextBlock { Text = "App ID:", FontSize = 12, VerticalAlignment = VerticalAlignment.Center };
            lblFsId.SetResourceReference(TextBlock.ForegroundProperty, "FgSub");
            _txtFsAppId = CreateTextBox();
            _txtFsAppId.Margin = new Thickness(0, 0, 10, 0);
            var lblFsSec = new TextBlock { Text = "App Secret:", FontSize = 12, VerticalAlignment = VerticalAlignment.Center };
            lblFsSec.SetResourceReference(TextBlock.ForegroundProperty, "FgSub");
            _pwdFsSecret = CreatePasswordBox();
            Grid.SetColumn(lblFsId, 0); Grid.SetColumn(_txtFsAppId, 1); Grid.SetColumn(lblFsSec, 2); Grid.SetColumn(_pwdFsSecret, 3);
            fsGrid.Children.Add(lblFsId); fsGrid.Children.Add(_txtFsAppId); fsGrid.Children.Add(lblFsSec); fsGrid.Children.Add(_pwdFsSecret);
            chStack.Children.Add(fsGrid);

            var fsUidRow = new DockPanel { Margin = new Thickness(18, 0, 0, 10) };
            var lblFsUid = new TextBlock { Text = I18n.T("白名单 open_id：", "Allow open_id: "), FontSize = 12, Width = 104, VerticalAlignment = VerticalAlignment.Center };
            lblFsUid.SetResourceReference(TextBlock.ForegroundProperty, "FgSub");
            DockPanel.SetDock(lblFsUid, Dock.Left);
            _txtFsUsers = CreateTextBox();
            _txtFsUsers.ToolTip = I18n.T("飞书 open_id（ou_ 开头，多个用逗号分隔；不确定时可先留空发一句 hi 看日志）", "Feishu open_id (starts with ou_, comma-separated)");
            fsUidRow.Children.Add(lblFsUid);
            fsUidRow.Children.Add(_txtFsUsers);
            chStack.Children.Add(fsUidRow);

            var chBtnRow = new DockPanel();
            var btnSaveChannels = CreatePrimaryButton(I18n.T("保存多通道配置", "Save Channels"));
            btnSaveChannels.Padding = new Thickness(14, 6, 14, 6);
            btnSaveChannels.Click += async (s, e) => await SaveMultiChannelsAsync();
            DockPanel.SetDock(btnSaveChannels, Dock.Right);
            chBtnRow.Children.Add(btnSaveChannels);
            var chNote = new TextBlock { Text = I18n.T("保存时自动备份 config.json.bak；修改后重启 Relay 生效", "Auto-backs up config.json.bak; restart Relay to apply"), FontSize = 11.5, VerticalAlignment = VerticalAlignment.Center };
            chNote.SetResourceReference(TextBlock.ForegroundProperty, "FgMuted");
            chBtnRow.Children.Add(chNote);
            chStack.Children.Add(chBtnRow);

            chCard.Child = chStack;
            stack.Children.Add(chCard);

            scroll.Content = stack;
            return scroll;
        }

        private Border CreatePresetCard(string key, string title, string sub, string desc)
        {
            var card = new Border
            {
                CornerRadius = new CornerRadius(12),
                Padding = new Thickness(12),
                BorderThickness = new Thickness(1.5),
                Cursor = Cursors.Hand
            };
            card.SetResourceReference(Border.BackgroundProperty, "BgCard");
            card.SetResourceReference(Border.BorderBrushProperty, "BorderMain");

            var st = new StackPanel();
            var row = new DockPanel { Margin = new Thickness(0, 0, 0, 5) };
            var tbSub = new TextBlock { Text = sub, FontSize = 11 };
            tbSub.SetResourceReference(TextBlock.ForegroundProperty, "AccentGold");
            DockPanel.SetDock(tbSub, Dock.Right);
            row.Children.Add(tbSub);
            var tbTitle = new TextBlock { Text = title, FontSize = 13.5, FontWeight = FontWeights.SemiBold };
            tbTitle.SetResourceReference(TextBlock.ForegroundProperty, "FgMain");
            row.Children.Add(tbTitle);

            var tbDesc = new TextBlock { Text = desc, FontSize = 11.5, TextWrapping = TextWrapping.Wrap };
            tbDesc.SetResourceReference(TextBlock.ForegroundProperty, "FgSub");
            st.Children.Add(row);
            st.Children.Add(tbDesc);
            card.Child = st;
            card.MouseLeftButtonUp += async (s, e) => await OnPresetCardClickedAsync(key);
            _presetCards[key] = card;
            return card;
        }

        private UIElement BuildLogsTab()
        {
            var grid = new Grid();
            grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            grid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });

            var bar = new DockPanel { Margin = new Thickness(0, 0, 0, 10) };
            var rightBtns = new StackPanel { Orientation = Orientation.Horizontal };
            DockPanel.SetDock(rightBtns, Dock.Right);

            var btnQr = CreateFlatButton(I18n.T("独立终端扫码", "QR Console"), 6);
            btnQr.Margin = new Thickness(0, 0, 6, 0);
            btnQr.Click += async (s, e) => await OpenNapCatQrConsoleAsync();

            var btnClear = CreateFlatButton(I18n.T("清屏", "Clear"), 6);
            btnClear.Margin = new Thickness(0, 0, 6, 0);
            btnClear.Click += (s, e) =>
            {
                _pm.ClearBuffers(_activeLogSource == "napcat", _activeLogSource == "relay");
                _txtLogConsole.Clear();
            };

            var btnOpenLog = CreateFlatButton(I18n.T("打开日志文件", "Open Log File"), 6);
            btnOpenLog.Click += (s, e) => OpenPathInShell(_activeLogSource == "napcat" ? _store.NapCatStdoutLogPath : _store.RelayLogPath);

            rightBtns.Children.Add(btnQr);
            rightBtns.Children.Add(btnClear);
            rightBtns.Children.Add(btnOpenLog);
            bar.Children.Add(rightBtns);

            var swWrap = new Border { CornerRadius = new CornerRadius(9), Padding = new Thickness(3), BorderThickness = new Thickness(1), HorizontalAlignment = HorizontalAlignment.Left };
            swWrap.SetResourceReference(Border.BackgroundProperty, "BgCard2");
            swWrap.SetResourceReference(Border.BorderBrushProperty, "BorderMain");
            var swRow = new StackPanel { Orientation = Orientation.Horizontal };
            _btnLogNapCat = CreateFlatButton(I18n.T("NapCat 输出（无黑窗）", "NapCat Output (Silent)"), 6);
            _btnLogNapCat.BorderThickness = new Thickness(0);
            _btnLogNapCat.Click += (s, e) => SwitchLogSource("napcat");
            _btnLogRelay = CreateFlatButton(I18n.T("Relay 输出", "Relay Output"), 6);
            _btnLogRelay.BorderThickness = new Thickness(0);
            _btnLogRelay.Margin = new Thickness(3, 0, 0, 0);
            _btnLogRelay.Click += (s, e) => SwitchLogSource("relay");
            swRow.Children.Add(_btnLogNapCat);
            swRow.Children.Add(_btnLogRelay);
            swWrap.Child = swRow;
            bar.Children.Add(swWrap);

            Grid.SetRow(bar, 0);
            grid.Children.Add(bar);

            var termBorder = new Border { CornerRadius = new CornerRadius(12), BorderThickness = new Thickness(1), Padding = new Thickness(6) };
            termBorder.SetResourceReference(Border.BackgroundProperty, "BgTerm");
            termBorder.SetResourceReference(Border.BorderBrushProperty, "BorderMain");

            _txtLogConsole = new TextBox
            {
                IsReadOnly = true,
                AcceptsReturn = true,
                TextWrapping = TextWrapping.Wrap,
                VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
                BorderThickness = new Thickness(0),
                Background = Brushes.Transparent,
                FontFamily = new FontFamily("Consolas, Cascadia Mono"),
                FontSize = 12,
                Padding = new Thickness(6)
            };
            _txtLogConsole.SetResourceReference(TextBox.ForegroundProperty, "FgTerm");
            termBorder.Child = _txtLogConsole;
            Grid.SetRow(termBorder, 1);
            grid.Children.Add(termBorder);
            return grid;
        }

        // ---------- Theme, Tabs, Controls Helpers ----------

        private void ToggleTheme()
        {
            _settings.Theme = (_settings.Theme == "parchment") ? "starlit" : "parchment";
            _store.SaveLauncherSettings(_settings);
            ThemeManager.ApplyTheme(this.Resources, _settings.Theme);
            _btnThemeToggle.Content = (_settings.Theme == "parchment") ? I18n.T("☾ 深灰机械", "☾ Dark Slate") : I18n.T("☀ 极简浅灰", "☀ Light Slate");
            RefreshNavHighlight();
            RefreshPresetCardHighlight();
            RefreshEngineButtonsVisual();
            RefreshLogSwitchVisual();
        }

        private void ToggleLanguage()
        {
            string prevTab = _activeTab;
            bool dirtyVisible = (_dirtyBanner != null && _dirtyBanner.Visibility == Visibility.Visible);
            _settings.Language = I18n.IsEn ? "zh" : "en";
            I18n.SetLanguage(_settings.Language);
            _store.SaveLauncherSettings(_settings);

            this.Title = I18n.T("YuanRelay · 本地多引擎 AI 控制台", "YuanRelay · Local Multi-Engine AI Console");

            _navButtons.Clear();
            _tabViews.Clear();
            _presetCards.Clear();
            _ovChDots.Clear();
            _ovChPills.Clear();
            _ovChPillTexts.Clear();
            _ovChSubs.Clear();
            _ovEngDots.Clear();
            _ovEngPills.Clear();
            _ovEngPillTexts.Clear();
            _ovEngSubs.Clear();

            InitializeTrayMenu();
            if (_trayIcon != null) _trayIcon.SetContextMenu(_trayMenu);
            BuildUi();
            BindSettingsToUi();
            if (_lastReport != null)
            {
                RenderSelfCheckReport(_lastReport);
            }
            SwitchTab(prevTab);
            if (dirtyVisible && _dirtyBanner != null) _dirtyBanner.Visibility = Visibility.Visible;
            if (_activeTab == "logs") RefreshLogConsoleText();
            UpdateTrayStatusText();
            SetStatus(I18n.T("已切换为简体中文界面", "Switched UI language to English"));
            Task ignored = PollLiveStatusAsync();
        }

        private void SwitchTab(string key)
        {
            _activeTab = key;
            foreach (var kv in _tabViews)
            {
                kv.Value.Visibility = (kv.Key == key) ? Visibility.Visible : Visibility.Collapsed;
            }
            RefreshNavHighlight();
            if (key == "logs") RefreshLogConsoleText();
        }

        private void RefreshNavHighlight()
        {
            foreach (var kv in _navButtons)
            {
                if (kv.Key == _activeTab)
                {
                    kv.Value.SetResourceReference(Button.BackgroundProperty, "BgCard");
                    kv.Value.SetResourceReference(Button.BorderBrushProperty, "BorderMain");
                }
                else
                {
                    kv.Value.Background = Brushes.Transparent;
                    kv.Value.BorderBrush = Brushes.Transparent;
                }
            }
        }

        private void SwitchLogSource(string src)
        {
            _activeLogSource = src;
            RefreshLogSwitchVisual();
            RefreshLogConsoleText();
        }

        private void RefreshLogSwitchVisual()
        {
            if (_activeLogSource == "napcat")
            {
                _btnLogNapCat.SetResourceReference(Button.BackgroundProperty, "YuanGrad");
                _btnLogNapCat.Foreground = Brushes.White;
                _btnLogRelay.Background = Brushes.Transparent;
                _btnLogRelay.SetResourceReference(Button.ForegroundProperty, "FgSub");
            }
            else
            {
                _btnLogRelay.SetResourceReference(Button.BackgroundProperty, "YuanGrad");
                _btnLogRelay.Foreground = Brushes.White;
                _btnLogNapCat.Background = Brushes.Transparent;
                _btnLogNapCat.SetResourceReference(Button.ForegroundProperty, "FgSub");
            }
        }

        private void RefreshLogConsoleText()
        {
            List<string> lines = (_activeLogSource == "napcat") ? _pm.GetNapCatLogSnapshot() : _pm.GetRelayLogSnapshot();
            if (lines.Count == 0)
            {
                _txtLogConsole.Text = (_activeLogSource == "napcat")
                    ? I18n.T("（尚未收到 NapCat 无黑窗输出；点击「一键启动」后实时日志将显示在这里）", "(No NapCat output yet; click Start All to stream live logs here)")
                    : I18n.T("（尚未收到 Relay 输出；启动 Relay 后实时日志将显示在这里）", "(No Relay output yet; start Relay to stream live logs here)");
            }
            else
            {
                _txtLogConsole.Text = string.Join(Environment.NewLine, lines.ToArray());
                _txtLogConsole.ScrollToEnd();
            }
        }

        private void OnLiveLogLine(string source, string line)
        {
            if (_exiting) return;
            Dispatcher.BeginInvoke(new Action(() =>
            {
                if (_activeTab == "logs" && _activeLogSource == source)
                {
                    if (_txtLogConsole.Text.StartsWith("（尚未收到") || _txtLogConsole.Text.StartsWith("(No ")) _txtLogConsole.Clear();
                    _txtLogConsole.AppendText(line + Environment.NewLine);
                    if (_txtLogConsole.LineCount > 450)
                    {
                        RefreshLogConsoleText();
                    }
                    else
                    {
                        _txtLogConsole.ScrollToEnd();
                    }
                }
            }));
        }

        private void BindSettingsToUi()
        {
            _loadingUi = true;
            try
            {
                _txtWsUrl.Text = !string.IsNullOrWhiteSpace(_settings.WsUrl)
                    ? _settings.WsUrl
                    : (_relayCfg != null ? _relayCfg.OneBotUrl : "ws://127.0.0.1:3001");
                string tok = _relayCfg != null ? (_relayCfg.OneBotAccessToken ?? "") : "";
                _pwdToken.Password = tok;
                _txtTokenPlain.Text = tok;

                string ncDir, ncSrc;
                DependencyChecker.FindNapCatDir(_store, _settings, out ncDir, out ncSrc);
                _txtNapCatDir.Text = ncDir ?? "";
                _chkNapCatSilent.IsChecked = _settings.NapCatSilent;

                string nlm = (_settings.NapCatLoginMode ?? "manual").ToLowerInvariant();
                _rbNcLoginFixed.IsChecked = (nlm == "fixed");
                _rbNcLoginLast.IsChecked = (nlm == "last");
                _rbNcLoginManual.IsChecked = (nlm != "fixed" && nlm != "last");
                _txtNcFixedUin.Text = _settings.NapCatFixedUin ?? "";
                RebuildKnownUinButtons(ncDir);

                string nwm = (_settings.NapCatWebUiMode ?? "on_login").ToLowerInvariant();
                _rbWebUiAlways.IsChecked = (nwm == "always");
                _rbWebUiNever.IsChecked = (nwm == "never");
                _rbWebUiOnLogin.IsChecked = (nwm != "always" && nwm != "never");

                string slDir, slSrc;
                DependencyChecker.FindSnowLumaDir(_settings, out slDir, out slSrc);
                _txtSnowLumaDir.Text = slDir ?? "";

                bool managed = string.Equals(_settings.CustomLaunchMode, "managed", StringComparison.OrdinalIgnoreCase);
                _rbCustomManaged.IsChecked = managed;
                _rbCustomExternal.IsChecked = !managed;
                _txtCustomExe.Text = _settings.CustomExePath ?? "";
                _txtCustomArgs.Text = _settings.CustomArgs ?? "";
                _txtCustomWebUiUrl.Text = _settings.CustomWebUiUrl ?? "";

                _chkPreventSleep.IsChecked = _settings.PreventSleep;
                _chkAutoRestart.IsChecked = _settings.AutoRestart;
                string exePath = System.Diagnostics.Process.GetCurrentProcess().MainModule.FileName;
                bool regStartup = LauncherStore.IsWindowsStartupEnabled(exePath);
                _settings.LaunchAtStartup = regStartup;
                if (_chkLaunchAtStartup != null) _chkLaunchAtStartup.IsChecked = regStartup;
                if (_chkAutoStartServices != null) _chkAutoStartServices.IsChecked = _settings.AutoStartServices;

                bool dispOn = (_relayCfg == null || _relayCfg.DispatchEnabled);
                _chkDispatchEnabled.IsChecked = dispOn;
                _selectedHarness = (_relayCfg != null && string.Equals(_relayCfg.DispatchHarness, "agy", StringComparison.OrdinalIgnoreCase)) ? "agy" : "cc";
                _cmbAgyModel.Text = _relayCfg != null ? (_relayCfg.DispatchModel ?? "") : "";
                RefreshCcModels(false);
                if (_cmbCcEffort != null)
                {
                    string eff = (_relayCfg != null ? (_relayCfg.DispatchEffort ?? "medium") : "medium").Trim().ToLowerInvariant();
                    _cmbCcEffort.SelectedIndex = (eff == "low") ? 0 : ((eff == "high") ? 2 : 1);
                }

                if (_chkOneBotEnabled != null)
                {
                    _chkOneBotEnabled.IsChecked = (_relayCfg == null || _relayCfg.OneBotEnabled);
                    _chkTgEnabled.IsChecked = (_relayCfg != null && _relayCfg.TelegramEnabled);
                    _pwdTgToken.Password = _relayCfg != null ? (_relayCfg.TelegramBotToken ?? "") : "";
                    _txtTgUsers.Text = _relayCfg != null ? string.Join(", ", _relayCfg.TelegramAllowUsers.ToArray()) : "";
                    _chkDcEnabled.IsChecked = (_relayCfg != null && _relayCfg.DiscordEnabled);
                    _pwdDcToken.Password = _relayCfg != null ? (_relayCfg.DiscordBotToken ?? "") : "";
                    _txtDcUsers.Text = _relayCfg != null ? string.Join(", ", _relayCfg.DiscordAllowUsers.ToArray()) : "";
                    _chkFsEnabled.IsChecked = (_relayCfg != null && _relayCfg.FeishuEnabled);
                    _txtFsAppId.Text = _relayCfg != null ? (_relayCfg.FeishuAppId ?? "") : "";
                    _pwdFsSecret.Password = _relayCfg != null ? (_relayCfg.FeishuAppSecret ?? "") : "";
                    _txtFsUsers.Text = _relayCfg != null ? string.Join(", ", _relayCfg.FeishuAllowUsers.ToArray()) : "";
                }

                RefreshDispatchEnabledUi();
                RefreshEngineButtonsVisual();
                RefreshNapCatLoginUi();
                RefreshPresetCardHighlight();
                UpdateCustomManagedInputs();
                RefreshLogSwitchVisual();
                RefreshOverviewChannels(_lastHealth, _lastPortListening);
                UpdateVisualStars(TrayHealthState.Stopped);
            }
            finally
            {
                _loadingUi = false;
            }
        }

        private void OnOptionToggleChanged(object sender, RoutedEventArgs e)
        {
            if (_loadingUi) return;
            _settings.PreventSleep = (_chkPreventSleep.IsChecked == true);
            _settings.AutoRestart = (_chkAutoRestart.IsChecked == true);
            if (_chkAutoStartServices != null) _settings.AutoStartServices = (_chkAutoStartServices.IsChecked == true);
            _store.SaveLauncherSettings(_settings);
            _pm.SetPreventSleep(_settings.PreventSleep);
        }

        private void OnStartupToggleChanged(object sender, RoutedEventArgs e)
        {
            if (_loadingUi) return;
            bool want = (_chkLaunchAtStartup.IsChecked == true);
            string exePath = System.Diagnostics.Process.GetCurrentProcess().MainModule.FileName;
            string err;
            if (!LauncherStore.SetWindowsStartupEnabled(want, exePath, out err))
            {
                _loadingUi = true;
                try { _chkLaunchAtStartup.IsChecked = !want; }
                finally { _loadingUi = false; }
                SetStatus(I18n.T("设置开机自启失败：", "Failed to update Windows startup: ") + err);
                MessageBox.Show(this, I18n.T("无法写入当前用户开机启动项：", "Failed to write HKCU Run key: ") + err, I18n.T("开机自动启动", "Windows Startup"), MessageBoxButton.OK, MessageBoxImage.Warning);
                return;
            }
            _settings.LaunchAtStartup = want;
            if (want && _chkAutoStartServices != null && _chkAutoStartServices.IsChecked != true)
            {
                _loadingUi = true;
                try { _chkAutoStartServices.IsChecked = true; }
                finally { _loadingUi = false; }
                _settings.AutoStartServices = true;
            }
            _store.SaveLauncherSettings(_settings);
            SetStatus(want
                ? (_settings.AutoStartServices
                    ? I18n.T("已开启开机自动启动（登录桌面后自动一键自启并入托盘）", "Windows startup enabled (auto-start services silently in tray)")
                    : I18n.T("已开启开机自动启动（仅启动托盘）", "Windows startup enabled (tray only)"))
                : I18n.T("已取消开机自动启动", "Windows startup disabled"));
        }

        private void SyncTokenVisibility(bool show)
        {
            if (show)
            {
                _txtTokenPlain.Text = _pwdToken.Password;
                _pwdToken.Visibility = Visibility.Collapsed;
                _txtTokenPlain.Visibility = Visibility.Visible;
            }
            else
            {
                _pwdToken.Password = _txtTokenPlain.Text;
                _txtTokenPlain.Visibility = Visibility.Collapsed;
                _pwdToken.Visibility = Visibility.Visible;
            }
        }

        private string GetCurrentTokenInput()
        {
            return (_chkShowToken.IsChecked == true) ? _txtTokenPlain.Text : _pwdToken.Password;
        }

        private void SelectHarnessUi(string hid)
        {
            _selectedHarness = hid;
            RefreshEngineButtonsVisual();
        }

        private async Task OnDispatchEnabledToggledAsync(bool enabled)
        {
            if (_loadingUi) return;
            RefreshDispatchEnabledUi();
            if (_relayCfg == null || !_relayCfg.Exists) return;
            _store.MutateRelayConfig(root =>
            {
                var disp = JsonUtil.EnsureDict(root, "dispatch");
                disp["enabled"] = enabled;
            });
            MarkConfigChangedIfRelayRunning();
            SetStatus(enabled
                ? I18n.T("已开启自然语言前台总台（重启 Relay 后生效）", "Natural-language dispatcher enabled (restart Relay to apply)")
                : I18n.T("已切换为纯 / 指令高效模式（重启 Relay 后生效）", "Switched to pure / command mode (restart Relay to apply)"));
            await RunSelfCheckAsync();
        }

        private void RefreshDispatchEnabledUi()
        {
            bool on = (_chkDispatchEnabled != null && _chkDispatchEnabled.IsChecked == true);
            if (_pnlEngineControls != null) _pnlEngineControls.Visibility = on ? Visibility.Visible : Visibility.Collapsed;
            if (_tbPureCmdHint != null) _tbPureCmdHint.Visibility = on ? Visibility.Collapsed : Visibility.Visible;
        }

        private void RefreshNapCatLoginUi()
        {
            string last = _settings != null ? (_settings.NapCatLastLoginUin ?? "") : "";
            if (_rbNcLoginLast != null)
            {
                _rbNcLoginLast.Content = string.IsNullOrEmpty(last)
                    ? I18n.T("自动登录上次成功 QQ（尚无记录）", "Auto sign-in last QQ (none)")
                    : I18n.T("自动登录上次成功 QQ（" + last + "）", "Auto sign-in last QQ (" + last + ")");
            }
            if (_btnNcClearLast != null) _btnNcClearLast.IsEnabled = !string.IsNullOrEmpty(last);
            bool isFixed = (_rbNcLoginFixed != null && _rbNcLoginFixed.IsChecked == true);
            if (_txtNcFixedUin != null) _txtNcFixedUin.IsEnabled = isFixed;
            if (_pnlNcKnownUins != null) _pnlNcKnownUins.Visibility = (isFixed && _pnlNcKnownUins.Children.Count > 0) ? Visibility.Visible : Visibility.Collapsed;
        }

        private void RebuildKnownUinButtons(string ncDir)
        {
            if (_pnlNcKnownUins == null) return;
            _pnlNcKnownUins.Children.Clear();
            List<string> uins = DependencyChecker.ListNapCatKnownUins(ncDir);
            if (uins.Count == 0) return;
            var lbl = new TextBlock { Text = I18n.T("已检出本机 NapCat 账号（点选填入）：", "Detected NapCat accounts (click to fill): "), FontSize = 11.5, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 6, 2) };
            lbl.SetResourceReference(TextBlock.ForegroundProperty, "FgMuted");
            _pnlNcKnownUins.Children.Add(lbl);
            foreach (string u in uins)
            {
                string captured = u;
                var b = CreateFlatButton(captured, 5);
                b.Padding = new Thickness(7, 2, 7, 2);
                b.FontSize = 11;
                b.FontFamily = new FontFamily("Consolas");
                b.Margin = new Thickness(0, 0, 6, 2);
                b.Click += (s, e) =>
                {
                    _rbNcLoginFixed.IsChecked = true;
                    _txtNcFixedUin.Text = captured;
                    RefreshNapCatLoginUi();
                };
                _pnlNcKnownUins.Children.Add(b);
            }
        }

        private void ClearLastLoginUin()
        {
            _settings.NapCatLastLoginUin = "";
            _store.SaveLauncherSettings(_settings);
            RefreshNapCatLoginUi();
            SetStatus("已清除上次登录 QQ 记忆");
        }

        private void OnNapCatLoggedInUin(string uin)
        {
            if (string.IsNullOrWhiteSpace(uin)) return;
            Dispatcher.BeginInvoke(new Action(() =>
            {
                if (!string.Equals(_settings.NapCatLastLoginUin, uin, StringComparison.Ordinal))
                {
                    _settings.NapCatLastLoginUin = uin;
                    _store.SaveLauncherSettings(_settings);
                    RefreshNapCatLoginUi();
                    SetStatus("已记住本次成功登录的 QQ：" + uin);
                }
            }));
        }

        private void OpenProtocolWebUi()
        {
            SaveProtocolSilently();
            var r = _pm.OpenProtocolWebUi(_settings);
            SetStatus(r.Message);
            if (!r.Ok) MessageBox.Show(this, r.Message, "打开 WebUI", MessageBoxButton.OK, MessageBoxImage.Information);
        }

        private void RefreshEngineButtonsVisual()
        {
            bool isAgy = (_selectedHarness == "agy");
            if (isAgy)
            {
                _btnEngAgy.SetResourceReference(Button.BackgroundProperty, "YuanGrad");
                _btnEngAgy.Foreground = Brushes.White;
                _btnEngCc.Background = Brushes.Transparent;
                _btnEngCc.SetResourceReference(Button.ForegroundProperty, "FgSub");
            }
            else
            {
                _btnEngCc.SetResourceReference(Button.BackgroundProperty, "YuanGrad");
                _btnEngCc.Foreground = Brushes.White;
                _btnEngAgy.Background = Brushes.Transparent;
                _btnEngAgy.SetResourceReference(Button.ForegroundProperty, "FgSub");
            }
            _cmbAgyModel.Visibility = isAgy ? Visibility.Visible : Visibility.Collapsed;
            _cmbAgyModel.IsEnabled = isAgy;
            _btnRefreshModels.Visibility = Visibility.Visible;
            _btnRefreshModels.IsEnabled = true;
            if (_cmbCcModel != null) _cmbCcModel.Visibility = isAgy ? Visibility.Collapsed : Visibility.Visible;
            if (_cmbCcEffort != null) _cmbCcEffort.Visibility = isAgy ? Visibility.Collapsed : Visibility.Visible;
        }

        private void RefreshPresetCardHighlight()
        {
            string preset = (_settings.ProtocolPreset ?? "napcat").ToLowerInvariant();
            foreach (var kv in _presetCards)
            {
                kv.Value.SetResourceReference(Border.BorderBrushProperty, (kv.Key == preset) ? "AccentIndigo" : "BorderMain");
            }
            _pnlNapCatCfg.Visibility = (preset == "napcat") ? Visibility.Visible : Visibility.Collapsed;
            _pnlSnowLumaCfg.Visibility = (preset == "snowluma") ? Visibility.Visible : Visibility.Collapsed;
            _pnlCustomCfg.Visibility = (preset == "custom") ? Visibility.Visible : Visibility.Collapsed;

            string pName = preset == "napcat" ? "NapCat" : (preset == "snowluma" ? "SnowLuma" : I18n.T("自定义 WS", "Custom WS"));
            _tbNavProtoBadge.Text = pName;
            _tbProtoCardTitle.Text = I18n.T("协议端 · ", "Protocol · ") + pName;
            _btnQrScan.Visibility = (preset == "napcat") ? Visibility.Visible : Visibility.Collapsed;
            if (_btnOpenWebUi != null) _btnOpenWebUi.Visibility = (preset == "snowluma") ? Visibility.Collapsed : Visibility.Visible;
        }

        private void UpdateCustomManagedInputs()
        {
            bool en = (_rbCustomManaged.IsChecked == true);
            _txtCustomExe.IsEnabled = en;
            _txtCustomArgs.IsEnabled = en;
        }

        // ---------- Self Check ----------

        private async Task RunSelfCheckAsync()
        {
            SetStatus(I18n.T("正在执行本地依赖自检…", "Running local dependency check..."));
            _btnRecheck.IsEnabled = false;
            try
            {
                _relayCfg = _store.LoadRelayConfig();
                _lastReport = await DependencyChecker.RunAllAsync(_store, _settings, _relayCfg);
                RenderSelfCheckReport(_lastReport);
                RefreshCcModels(false);
                SetStatus(_lastReport.BlockReason);
            }
            catch (Exception ex)
            {
                SetStatus(I18n.T("自检出错：", "Self-check error: ") + ex.Message);
            }
            finally
            {
                _btnRecheck.IsEnabled = true;
            }
        }

        private void RenderSelfCheckReport(CheckReport report)
        {
            if (report == null) return;
            _depsListPanel.Children.Clear();
            int reqTotal = 0;
            int reqOk = 0;

            foreach (var it in report.Items)
            {
                if (it.Required)
                {
                    reqTotal++;
                    if (it.Status != CheckStatus.Error) reqOk++;
                }
                _depsListPanel.Children.Add(CreateDependencyRowCard(it));
            }

            _tbNavDepsBadge.Text = string.Format("{0}/{1}", reqOk, reqTotal);
            _navDepsBadge.SetResourceReference(Border.BackgroundProperty, (reqOk == reqTotal) ? "PillOkBg" : "PillErrBg");
            _tbNavDepsBadge.SetResourceReference(TextBlock.ForegroundProperty, (reqOk == reqTotal) ? "StatusOk" : "StatusErr");

            _tbQuickDepsSummary.Text = I18n.IsEn
                ? string.Format("Local checks: {0}/{1} required ready · {2}", reqOk, reqTotal, report.CanStartAll ? "Ready to start" : "Action required")
                : string.Format("本地依赖自检：必需项 {0}/{1} 就绪 · {2}", reqOk, reqTotal, report.BlockReason);
            RefreshOverviewEngines(report);
            RefreshOverviewChannels(_lastHealth, _lastPortListening);
            _btnClearLock.IsEnabled = report.HasStaleRelayPid;
            _btnStartAll.IsEnabled = !_busy && report.CanStartAll;
        }

        private Border CreateDependencyRowCard(CheckItem it)
        {
            var card = new Border { CornerRadius = new CornerRadius(11), Padding = new Thickness(12, 9, 12, 9), BorderThickness = new Thickness(1), Margin = new Thickness(0, 0, 0, 8) };
            card.SetResourceReference(Border.BackgroundProperty, "BgCard");
            card.SetResourceReference(Border.BorderBrushProperty, "BorderMain");

            var g = new Grid();
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            string badgeText;
            string bgKey, fgKey;
            switch (it.Status)
            {
                case CheckStatus.Ok: badgeText = I18n.T("✓ 正常", "✓ Ready"); bgKey = "PillOkBg"; fgKey = "StatusOk"; break;
                case CheckStatus.Warn: badgeText = I18n.T("! 警告", "! Warn"); bgKey = "PillWarnBg"; fgKey = "StatusWarn"; break;
                case CheckStatus.Error: badgeText = I18n.T("✗ 缺失", "✗ Missing"); bgKey = "PillErrBg"; fgKey = "StatusErr"; break;
                default: badgeText = I18n.T("- 未启用", "- Off"); bgKey = "PillIdleBg"; fgKey = "StatusIdle"; break;
            }
            var pill = new Border { CornerRadius = new CornerRadius(9), Padding = new Thickness(8, 2, 8, 2), Margin = new Thickness(0, 0, 12, 0), VerticalAlignment = VerticalAlignment.Center };
            pill.SetResourceReference(Border.BackgroundProperty, bgKey);
            var tbPill = new TextBlock { Text = badgeText, FontSize = 11.5, FontWeight = FontWeights.SemiBold };
            tbPill.SetResourceReference(TextBlock.ForegroundProperty, fgKey);
            pill.Child = tbPill;

            var mid = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            var headRow = new StackPanel { Orientation = Orientation.Horizontal };
            var tbName = new TextBlock { Text = it.Name, FontSize = 13, FontWeight = FontWeights.SemiBold };
            tbName.SetResourceReference(TextBlock.ForegroundProperty, "FgMain");
            var tbSrc = new TextBlock { Text = string.IsNullOrEmpty(it.Source) ? "" : ("  [" + it.Source + "]"), FontSize = 11.5, VerticalAlignment = VerticalAlignment.Center };
            tbSrc.SetResourceReference(TextBlock.ForegroundProperty, "FgMuted");
            headRow.Children.Add(tbName);
            headRow.Children.Add(tbSrc);

            var tbDet = new TextBlock { Text = it.Detail ?? "", FontSize = 11.5, FontFamily = new FontFamily("Consolas, Microsoft YaHei UI"), TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 2, 10, 0) };
            tbDet.SetResourceReference(TextBlock.ForegroundProperty, "FgSub");
            mid.Children.Add(headRow);
            mid.Children.Add(tbDet);

            var rightBtns = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            if (it.CanToggle)
            {
                var btnTog = CreateFlatButton(it.Enabled ? I18n.T("停用", "Disable") : I18n.T("启用", "Enable"), 6);
                btnTog.Margin = new Thickness(0, 0, 6, 0);
                btnTog.Click += async (s, e) => await ToggleOptionalDependencyAsync(it);
                rightBtns.Children.Add(btnTog);
            }
            if (it.CanBrowse)
            {
                var btnBr = CreateFlatButton(I18n.T("指定路径…", "Browse..."), 6);
                btnBr.Click += async (s, e) => await BrowseDependencyAsync(it);
                rightBtns.Children.Add(btnBr);
            }

            Grid.SetColumn(pill, 0);
            Grid.SetColumn(mid, 1);
            Grid.SetColumn(rightBtns, 2);
            g.Children.Add(pill);
            g.Children.Add(mid);
            g.Children.Add(rightBtns);
            card.Child = g;
            return card;
        }

        private async Task BrowseDependencyAsync(CheckItem it)
        {
            if (it.Key == "node")
            {
                string file = PickFile("选择 node.exe", "Node 可执行文件 (node.exe)|node.exe|所有文件 (*.*)|*.*");
                if (file == null) return;
                _settings.NodePath = file;
                _store.SaveLauncherSettings(_settings);
                if (_relayCfg != null && _relayCfg.Exists && _relayCfg.DshEnabled)
                {
                    _store.MutateRelayConfig(root => { JsonUtil.EnsureDict(root, "dsh")["nodePath"] = file; });
                    MarkConfigChangedIfRelayRunning();
                }
                await RunSelfCheckAsync();
            }
            else if (it.Key == "claude")
            {
                string file = PickFile("选择 Claude Code CLI", "Claude CLI|claude.exe;claude.cmd;cli.js;*.exe;*.cmd;*.js|所有文件 (*.*)|*.*");
                if (file == null) return;
                string node = _lastReport != null ? _lastReport.EffectiveNodePath : "";
                string cmd;
                List<string> args;
                string err;
                if (!DependencyChecker.ResolveClaudeSelection(file, node, out cmd, out args, out err))
                {
                    MessageBox.Show(this, err, "路径无效", MessageBoxButton.OK, MessageBoxImage.Warning);
                    return;
                }
                _store.MutateRelayConfig(root =>
                {
                    var cc = JsonUtil.EnsureDict(root, "cc");
                    cc["enabled"] = true;
                    cc["command"] = cmd;
                    cc["commandArgs"] = args.ToArray();
                });
                MarkConfigChangedIfRelayRunning();
                await RunSelfCheckAsync();
            }
            else if (it.Key == "protocol")
            {
                SwitchTab("protocol");
            }
            else if (it.Key == "dsh")
            {
                string file = PickFile("选择 DSH 的 bin.js", "bin.js|bin.js;*.js|所有文件 (*.*)|*.*");
                if (file == null) return;
                _store.MutateRelayConfig(root =>
                {
                    var dsh = JsonUtil.EnsureDict(root, "dsh");
                    dsh["enabled"] = true;
                    dsh["binJs"] = file;
                    if (_lastReport != null && !string.IsNullOrEmpty(_lastReport.EffectiveNodePath)) dsh["nodePath"] = _lastReport.EffectiveNodePath;
                });
                MarkConfigChangedIfRelayRunning();
                await RunSelfCheckAsync();
            }
            else if (it.Key == "agy")
            {
                string file = PickFile("选择 agy.exe", "agy.exe|agy.exe;*.exe|所有文件 (*.*)|*.*");
                if (file == null) return;
                _store.MutateRelayConfig(root =>
                {
                    var agy = JsonUtil.EnsureDict(root, "agy");
                    agy["enabled"] = true;
                    agy["command"] = file;
                });
                MarkConfigChangedIfRelayRunning();
                await RunSelfCheckAsync();
            }
            else if (it.Key == "codex")
            {
                string file = PickFile("选择 Codex CLI", "Codex CLI|codex.exe;codex.cmd;*.exe;*.cmd|所有文件 (*.*)|*.*");
                if (file == null) return;
                _store.MutateRelayConfig(root =>
                {
                    var codex = JsonUtil.EnsureDict(root, "codex");
                    codex["enabled"] = true;
                    codex["command"] = file;
                });
                MarkConfigChangedIfRelayRunning();
                await RunSelfCheckAsync();
            }
            else if (it.Key == "opencode")
            {
                string file = PickFile("选择 OpenCode CLI", "OpenCode CLI|opencode.exe;opencode.cmd;*.exe;*.cmd|所有文件 (*.*)|*.*");
                if (file == null) return;
                _store.MutateRelayConfig(root =>
                {
                    var oc = JsonUtil.EnsureDict(root, "opencode");
                    oc["enabled"] = true;
                    oc["command"] = file;
                });
                MarkConfigChangedIfRelayRunning();
                await RunSelfCheckAsync();
            }
            else if (it.Key == "balance")
            {
                string file = PickFile("选择 settings.json", "JSON (*.json)|*.json|所有文件 (*.*)|*.*");
                if (file == null) return;
                _store.MutateRelayConfig(root =>
                {
                    var bal = JsonUtil.EnsureDict(root, "balance");
                    bal["enabled"] = true;
                    bal["settingsPath"] = file;
                });
                MarkConfigChangedIfRelayRunning();
                await RunSelfCheckAsync();
            }
        }

        private async Task ToggleOptionalDependencyAsync(CheckItem it)
        {
            bool nextEnabled = !it.Enabled;
            string cfgKey = (it.Key == "claude") ? "cc" : it.Key;
            _store.MutateRelayConfig(root =>
            {
                var sec = JsonUtil.EnsureDict(root, cfgKey);
                sec["enabled"] = nextEnabled;
                if (nextEnabled && cfgKey == "dsh" && !string.IsNullOrEmpty(it.ResolvedPath)) sec["binJs"] = it.ResolvedPath;
                if (nextEnabled && (cfgKey == "agy" || cfgKey == "cc" || cfgKey == "codex" || cfgKey == "opencode") && !string.IsNullOrEmpty(it.ResolvedPath))
                {
                    sec["command"] = it.ResolvedPath;
                }
            });
            MarkConfigChangedIfRelayRunning();
            await RunSelfCheckAsync();
        }

        private void OpenOrCreateUserDoc(string fileName)
        {
            try
            {
                Directory.CreateDirectory(_store.DataDir);
                string target = System.IO.Path.Combine(_store.DataDir, fileName);
                if (!File.Exists(target))
                {
                    if (string.Equals(fileName, "persona.md", StringComparison.OrdinalIgnoreCase))
                    {
                        string example = System.IO.Path.Combine(_store.RootDir, "dispatch", "persona.example.md");
                        if (File.Exists(example))
                        {
                            File.Copy(example, target, false);
                        }
                        else
                        {
                            File.WriteAllText(target, "# 自定义前台称呼与语气\r\n\r\n- 称呼用户：直接称呼「你」\r\n- 语气风格：直接、简洁、先说结论\r\n", new UTF8Encoding(false));
                        }
                    }
                    else
                    {
                        File.WriteAllText(target, "# 个人档案（模型只读，不会自动修改）\r\n\r\n- 常用工作区：\r\n- 长期偏好与约定：\r\n", new UTF8Encoding(false));
                    }
                }
                Process.Start(new ProcessStartInfo(target) { UseShellExecute = true });
                SetStatus("已打开：" + target + "（保存后下一轮对话自动生效，无需重启）");
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "打开文件失败：" + ex.Message, "快捷编辑", MessageBoxButton.OK, MessageBoxImage.Warning);
            }
        }

        private async Task ClearStaleLockAsync()
        {
            try
            {
                if (File.Exists(_store.RelayPidPath)) File.Delete(_store.RelayPidPath);
                SetStatus("已清理残留锁文件 data\\relay.pid");
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "清理失败：" + ex.Message, "清理残留锁", MessageBoxButton.OK, MessageBoxImage.Error);
            }
            await RunSelfCheckAsync();
        }

        // ---------- Agy Models & Engine Save ----------

        private void RefreshAgyModelsBackground()
        {
            Task.Run(async () =>
            {
                await RefreshAgyModelsAsync(false);
            });
        }

        private async Task RefreshAgyModelsAsync(bool showFeedback)
        {
            if (showFeedback) SetStatus("正在拉取 agy models 列表…");
            string agyCmd = _relayCfg != null ? _relayCfg.AgyCommand : "agy";
            List<AgyModelOption> list = await ProcessManager.FetchAgyModelsAsync(agyCmd);
            Dispatcher.Invoke(() =>
            {
                string cur = _cmbAgyModel.Text;
                _agyModels = list;
                _cmbAgyModel.Items.Clear();
                foreach (var m in list)
                {
                    _cmbAgyModel.Items.Add(m.Label);
                }
                if (!string.IsNullOrWhiteSpace(cur))
                {
                    // Try match existing ID to label
                    string matched = null;
                    foreach (var m in list)
                    {
                        if (string.Equals(m.Id, cur, StringComparison.OrdinalIgnoreCase) || string.Equals(m.Label, cur, StringComparison.OrdinalIgnoreCase))
                        {
                            matched = m.Label;
                            break;
                        }
                    }
                    _cmbAgyModel.Text = matched ?? cur;
                }
                if (showFeedback)
                {
                    SetStatus(list.Count > 0
                        ? string.Format("已从 agy models 加载 {0} 个可用模型", list.Count)
                        : "未能拉取模型列表（请确认终端已执行 agy 登录且代理连通）");
                }
            });
        }

        private string ExtractSelectedModelId()
        {
            string raw = (_cmbAgyModel.Text ?? "").Trim();
            if (string.IsNullOrEmpty(raw)) return "";
            foreach (var m in _agyModels)
            {
                if (string.Equals(m.Label, raw, StringComparison.OrdinalIgnoreCase) || string.Equals(m.Id, raw, StringComparison.OrdinalIgnoreCase))
                {
                    return m.Id;
                }
            }
            int sep = raw.LastIndexOf(" — ", StringComparison.Ordinal);
            if (sep > 0) return raw.Substring(sep + 3).Trim();
            return raw;
        }

        private void RefreshCcModels(bool showFeedback)
        {
            if (_cmbCcModel == null) return;
            string prevSelected = (_cmbCcModel.SelectedItem as string ?? "").Trim();
            string savedCc = (_relayCfg != null ? (_relayCfg.DispatchCcModel ?? "") : "").Trim();
            string want = (!string.IsNullOrEmpty(prevSelected) && !prevSelected.StartsWith("(")) ? prevSelected : savedCc;

            string defModel;
            List<string> models = DependencyChecker.DiscoverCcConfiguredModels(_relayCfg, out defModel);
            string defaultLabel = string.IsNullOrEmpty(defModel)
                ? I18n.T("(沿用全局默认)", "(Use global default)")
                : I18n.T("(沿用全局默认 · " + defModel + ")", "(Global default · " + defModel + ")");

            _cmbCcModel.Items.Clear();
            _cmbCcModel.Items.Add(defaultLabel);
            bool foundWant = string.IsNullOrEmpty(want);
            for (int i = 0; i < models.Count; i++)
            {
                _cmbCcModel.Items.Add(models[i]);
                if (!foundWant && string.Equals(models[i], want, StringComparison.OrdinalIgnoreCase))
                {
                    foundWant = true;
                }
            }
            if (!foundWant && !string.IsNullOrEmpty(want))
            {
                _cmbCcModel.Items.Add(want);
            }

            if (string.IsNullOrEmpty(want))
            {
                _cmbCcModel.SelectedIndex = 0;
            }
            else
            {
                int matchIdx = 0;
                for (int i = 1; i < _cmbCcModel.Items.Count; i++)
                {
                    if (string.Equals(_cmbCcModel.Items[i] as string, want, StringComparison.OrdinalIgnoreCase))
                    {
                        matchIdx = i;
                        break;
                    }
                }
                _cmbCcModel.SelectedIndex = matchIdx;
            }

            if (showFeedback)
            {
                SetStatus(I18n.IsEn
                    ? string.Format("Loaded {0} model(s) from local CC settings (default: {1})", models.Count, string.IsNullOrEmpty(defModel) ? "unset" : defModel)
                    : string.Format("已从本机 CC 全局配置读取 {0} 个模型（默认：{1}）", models.Count, string.IsNullOrEmpty(defModel) ? "未指定" : defModel));
            }
        }

        private async Task SaveDispatchEngineAsync()
        {
            if (_relayCfg == null || !_relayCfg.Exists)
            {
                MessageBox.Show(this, "尚未生成 config.json，请先运行初始化向导。", "保存引擎", MessageBoxButton.OK, MessageBoxImage.Warning);
                return;
            }
            bool wantAgy = (_selectedHarness == "agy");
            string modelId = wantAgy ? ExtractSelectedModelId() : "";
            string ccModelId = "";
            if (!wantAgy && _cmbCcModel != null)
            {
                string rawCc = (_cmbCcModel.SelectedItem as string ?? "").Trim();
                if (!string.IsNullOrEmpty(rawCc) && !rawCc.StartsWith("(")) ccModelId = rawCc;
            }
            string ccEffort = "medium";
            if (_cmbCcEffort != null)
            {
                int idx = _cmbCcEffort.SelectedIndex;
                ccEffort = (idx == 0) ? "low" : ((idx == 2) ? "high" : "medium");
            }
            string detectedAgy = null;
            if (wantAgy && _lastReport != null)
            {
                foreach (var it in _lastReport.Items)
                {
                    if (it.Key == "agy" && !string.IsNullOrEmpty(it.ResolvedPath)) { detectedAgy = it.ResolvedPath; break; }
                }
            }

            _store.MutateRelayConfig(root =>
            {
                var disp = JsonUtil.EnsureDict(root, "dispatch");
                disp["harness"] = _selectedHarness;
                if (wantAgy)
                {
                    disp["model"] = modelId;
                    var agy = JsonUtil.EnsureDict(root, "agy");
                    agy["enabled"] = true;
                    if (!string.IsNullOrEmpty(detectedAgy)) agy["command"] = detectedAgy;
                }
                else
                {
                    disp["ccModel"] = ccModelId;
                    disp["effort"] = ccEffort;
                }
            });
            MarkConfigChangedIfRelayRunning();
            SetStatus(wantAgy
                ? (I18n.IsEn
                    ? string.Format("Saved dispatcher: agy (model: {0})", string.IsNullOrEmpty(modelId) ? "CLI default" : modelId)
                    : string.Format("前台引擎已保存为 agy（模型：{0}）", string.IsNullOrEmpty(modelId) ? "CLI默认" : modelId))
                : (I18n.IsEn
                    ? string.Format("Saved dispatcher: cc (model: {0} · effort: {1})", string.IsNullOrEmpty(ccModelId) ? "default" : ccModelId, ccEffort)
                    : string.Format("前台引擎已保存为 cc（模型：{0} · 强度：{1}）", string.IsNullOrEmpty(ccModelId) ? "沿用默认" : ccModelId, ccEffort)));
            await RunSelfCheckAsync();
        }

        // ---------- Protocol Actions ----------

        private async Task OnPresetCardClickedAsync(string preset)
        {
            _settings.ProtocolPreset = preset;
            _store.SaveLauncherSettings(_settings);
            RefreshPresetCardHighlight();
            await RunSelfCheckAsync();
        }

        private async Task BrowseNapCatDirAsync()
        {
            string dir = PickFolder("选择 NapCat 根目录（含 node.exe 与 index.js）", _txtNapCatDir.Text);
            if (dir == null) return;
            string exe, args, err;
            if (!DependencyChecker.ValidateNapCatDir(dir, out exe, out args, out err))
            {
                MessageBox.Show(this, "目录校验未通过：" + err, "NapCat 目录", MessageBoxButton.OK, MessageBoxImage.Warning);
                return;
            }
            _txtNapCatDir.Text = dir;
            _settings.NapCatDir = dir;
            _store.SaveLauncherSettings(_settings);
            RebuildKnownUinButtons(dir);
            RefreshNapCatLoginUi();
            await RunSelfCheckAsync();
        }

        private async Task BrowseSnowLumaDirAsync()
        {
            string dir = PickFolder("选择 SnowLuma 目录", _txtSnowLumaDir.Text);
            if (dir == null) return;
            string exe, err;
            if (!DependencyChecker.ValidateSnowLumaDir(dir, out exe, out err))
            {
                MessageBox.Show(this, "目录校验未通过：" + err, "SnowLuma 目录", MessageBoxButton.OK, MessageBoxImage.Warning);
                return;
            }
            _txtSnowLumaDir.Text = dir;
            _settings.SnowLumaDir = dir;
            _store.SaveLauncherSettings(_settings);
            await RunSelfCheckAsync();
        }

        private void BrowseCustomExe()
        {
            string file = PickFile("选择自定义协议端程序", "可执行文件 (*.exe;*.bat;*.cmd)|*.exe;*.bat;*.cmd|所有文件 (*.*)|*.*");
            if (file == null) return;
            _txtCustomExe.Text = file;
            _rbCustomManaged.IsChecked = true;
        }

        private async Task SaveProtocolSettingsAsync()
        {
            string wsUrl = _txtWsUrl.Text.Trim();
            string host, pq, err;
            int port;
            if (!RelayClient.ParseWsEndpoint(wsUrl, out host, out port, out pq, out err))
            {
                MessageBox.Show(this, err, "WebSocket 地址无效", MessageBoxButton.OK, MessageBoxImage.Warning);
                return;
            }

            string loginMode = (_rbNcLoginFixed.IsChecked == true) ? "fixed" : ((_rbNcLoginLast.IsChecked == true) ? "last" : "manual");
            string fixedUin = (_txtNcFixedUin.Text ?? "").Trim();
            if (loginMode == "fixed" && !ProcessManager.IsValidQqUin(fixedUin))
            {
                MessageBox.Show(this, "已选择「固定指定 QQ」，请填写有效的 5~12 位纯数字 QQ 号。", "NapCat 登录设置", MessageBoxButton.OK, MessageBoxImage.Warning);
                return;
            }
            string webUiMode = (_rbWebUiAlways.IsChecked == true) ? "always" : ((_rbWebUiNever.IsChecked == true) ? "never" : "on_login");

            _settings.WsUrl = wsUrl;
            _settings.NapCatDir = _txtNapCatDir.Text.Trim();
            _settings.NapCatSilent = (_chkNapCatSilent.IsChecked == true);
            _settings.NapCatLoginMode = loginMode;
            _settings.NapCatFixedUin = fixedUin;
            _settings.NapCatWebUiMode = webUiMode;
            _settings.SnowLumaDir = _txtSnowLumaDir.Text.Trim();
            _settings.CustomLaunchMode = (_rbCustomManaged.IsChecked == true) ? "managed" : "external";
            _settings.CustomExePath = _txtCustomExe.Text.Trim();
            _settings.CustomArgs = _txtCustomArgs.Text.Trim();
            _settings.CustomWebUiUrl = (_txtCustomWebUiUrl.Text ?? "").Trim();
            _store.SaveLauncherSettings(_settings);

            string newTok = GetCurrentTokenInput();
            bool relayCfgChanged = false;
            if (_relayCfg != null && _relayCfg.Exists)
            {
                if (!string.Equals(_relayCfg.OneBotUrl, wsUrl, StringComparison.Ordinal) ||
                    !string.Equals(_relayCfg.OneBotAccessToken ?? "", newTok, StringComparison.Ordinal))
                {
                    _store.MutateRelayConfig(root =>
                    {
                        var ob = JsonUtil.EnsureDict(root, "onebot");
                        ob["url"] = wsUrl;
                        ob["accessToken"] = newTok;
                    });
                    relayCfgChanged = true;
                }
            }
            if (relayCfgChanged) MarkConfigChangedIfRelayRunning();
            SetStatus(I18n.T(
                "协议端配置已保存" + (relayCfgChanged ? "（已同步 config.json 并备份 .bak）" : ""),
                "Protocol settings saved" + (relayCfgChanged ? " (synced config.json + .bak)" : "")));
            await RunSelfCheckAsync();
        }

        private static PasswordBox CreatePasswordBox()
        {
            var pb = new PasswordBox { Padding = new Thickness(8, 6, 8, 6), FontFamily = new FontFamily("Consolas"), BorderThickness = new Thickness(1) };
            pb.SetResourceReference(PasswordBox.BackgroundProperty, "BgCard2");
            pb.SetResourceReference(PasswordBox.ForegroundProperty, "FgMain");
            pb.SetResourceReference(PasswordBox.BorderBrushProperty, "BorderMain");
            pb.SetResourceReference(PasswordBox.CaretBrushProperty, "FgMain");
            return pb;
        }

        private static string[] ParseCsvIds(string raw)
        {
            var list = new List<string>();
            if (!string.IsNullOrWhiteSpace(raw))
            {
                string[] parts = raw.Split(new char[] { ',', '，', ';', '；', ' ', '\t', '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
                foreach (string p in parts)
                {
                    string t = p.Trim();
                    if (!string.IsNullOrEmpty(t)) list.Add(t);
                }
            }
            return list.ToArray();
        }

        private async Task SaveMultiChannelsAsync()
        {
            bool obOn = (_chkOneBotEnabled.IsChecked == true);
            bool tgOn = (_chkTgEnabled.IsChecked == true);
            string tgTok = (_pwdTgToken.Password ?? "").Trim();
            string[] tgUsers = ParseCsvIds(_txtTgUsers.Text);

            bool dcOn = (_chkDcEnabled.IsChecked == true);
            string dcTok = (_pwdDcToken.Password ?? "").Trim();
            string[] dcUsers = ParseCsvIds(_txtDcUsers.Text);

            bool fsOn = (_chkFsEnabled.IsChecked == true);
            string fsId = (_txtFsAppId.Text ?? "").Trim();
            string fsSec = (_pwdFsSecret.Password ?? "").Trim();
            string[] fsUsers = ParseCsvIds(_txtFsUsers.Text);

            _store.MutateRelayConfig(root =>
            {
                var ob = JsonUtil.EnsureDict(root, "onebot");
                ob["enabled"] = obOn;

                var tg = JsonUtil.EnsureDict(root, "telegram");
                tg["enabled"] = tgOn;
                tg["botToken"] = tgTok;
                tg["allowUsers"] = tgUsers;

                var dc = JsonUtil.EnsureDict(root, "discord");
                dc["enabled"] = dcOn;
                dc["botToken"] = dcTok;
                dc["allowUsers"] = dcUsers;

                var fs = JsonUtil.EnsureDict(root, "feishu");
                fs["enabled"] = fsOn;
                fs["appId"] = fsId;
                fs["appSecret"] = fsSec;
                fs["allowUsers"] = fsUsers;
            });
            MarkConfigChangedIfRelayRunning();
            SetStatus(I18n.T("多通道配置已保存至 config.json（已备份 .bak），重启 Relay 后生效", "Channels saved to config.json (.bak created). Restart Relay to apply."));
            await RunSelfCheckAsync();
        }

        private void SaveProtocolSilently()
        {
            string wsUrl = _txtWsUrl.Text.Trim();
            string host, pq, err;
            int port;
            if (RelayClient.ParseWsEndpoint(wsUrl, out host, out port, out pq, out err))
            {
                string loginMode = (_rbNcLoginFixed.IsChecked == true) ? "fixed" : ((_rbNcLoginLast.IsChecked == true) ? "last" : "manual");
                string webUiMode = (_rbWebUiAlways.IsChecked == true) ? "always" : ((_rbWebUiNever.IsChecked == true) ? "never" : "on_login");
                _settings.WsUrl = wsUrl;
                _settings.NapCatDir = _txtNapCatDir.Text.Trim();
                _settings.NapCatSilent = (_chkNapCatSilent.IsChecked == true);
                _settings.NapCatLoginMode = loginMode;
                _settings.NapCatFixedUin = (_txtNcFixedUin.Text ?? "").Trim();
                _settings.NapCatWebUiMode = webUiMode;
                _settings.SnowLumaDir = _txtSnowLumaDir.Text.Trim();
                _settings.CustomLaunchMode = (_rbCustomManaged.IsChecked == true) ? "managed" : "external";
                _settings.CustomExePath = _txtCustomExe.Text.Trim();
                _settings.CustomArgs = _txtCustomArgs.Text.Trim();
                _settings.CustomWebUiUrl = (_txtCustomWebUiUrl.Text ?? "").Trim();
                _store.SaveLauncherSettings(_settings);
            }
        }

        private async Task TestWsConnectionAsync()
        {
            _btnTestWs.IsEnabled = false;
            _tbWsTestResult.Text = "正在进行 WebSocket 握手测试…";
            try
            {
                WsTestResult res = await RelayClient.TestOneBotWebSocketAsync(_txtWsUrl.Text.Trim(), GetCurrentTokenInput(), 2500);
                _tbWsTestResult.Text = (res.HandshakeOk ? "✓ " : "✗ ") + res.Message;
                _tbWsTestResult.SetResourceReference(TextBlock.ForegroundProperty, res.HandshakeOk ? "StatusOk" : (res.AuthRejected ? "StatusWarn" : "StatusErr"));
            }
            finally
            {
                _btnTestWs.IsEnabled = true;
            }
        }

        // ---------- Service Start / Stop ----------

        private async Task StartAllAsync()
        {
            if (_busy) return;
            SaveProtocolSilently();
            await RunSelfCheckAsync();
            if (_lastReport == null || !_lastReport.CanStartAll)
            {
                MessageBox.Show(this, _lastReport != null ? _lastReport.BlockReason : "必需依赖未就绪", "无法启动", MessageBoxButton.OK, MessageBoxImage.Warning);
                return;
            }

            SetBusy(true);
            try
            {
                if (_relayCfg.OneBotEnabled)
                {
                    var pr = await _pm.StartProtocolAsync(_settings, msg => SetStatus(msg));
                    SetStatus(pr.Message);
                    if (!pr.Ok)
                    {
                        MessageBox.Show(this, pr.Message, "协议端启动未完成", MessageBoxButton.OK, MessageBoxImage.Warning);
                        return;
                    }
                }

                string token = _store.GetEffectiveControlToken(_relayCfg);
                var rr = await _pm.StartRelayAsync(_lastReport.EffectiveNodePath, _relayCfg.ControlPort, token, msg => SetStatus(msg));
                SetStatus(rr.Message);
                if (!rr.Ok)
                {
                    MessageBox.Show(this, rr.Message, "Relay 启动失败", MessageBoxButton.OK, MessageBoxImage.Error);
                }
                else
                {
                    _dirtyBanner.Visibility = Visibility.Collapsed;
                }
            }
            finally
            {
                SetBusy(false);
            }
            await PollLiveStatusAsync();
        }

        private async Task StopAllAsync()
        {
            if (_busy) return;
            SetBusy(true);
            try
            {
                SetStatus("正在优雅停止 Relay…");
                string token = _store.GetEffectiveControlToken(_relayCfg);
                var rr = await _pm.StopRelayAsync(_relayCfg.ControlPort, token);
                SetStatus(rr.Message);

                if (_pm.IsProtocolManagedByUs)
                {
                    SetStatus("正在清理托管协议端进程树…");
                    var pr = await _pm.StopProtocolAsync(false);
                    SetStatus(pr.Message);
                }
                _dirtyBanner.Visibility = Visibility.Collapsed;
            }
            finally
            {
                SetBusy(false);
            }
            await PollLiveStatusAsync();
        }

        private async Task StartProtocolOnlyAsync()
        {
            if (_busy) return;
            SaveProtocolSilently();
            SetBusy(true);
            try
            {
                var r = await _pm.StartProtocolAsync(_settings, msg => SetStatus(msg));
                SetStatus(r.Message);
                if (!r.Ok) MessageBox.Show(this, r.Message, "启动协议端", MessageBoxButton.OK, MessageBoxImage.Warning);
            }
            finally { SetBusy(false); }
            await PollLiveStatusAsync();
        }

        private async Task OpenNapCatQrConsoleAsync()
        {
            if (_busy) return;
            SaveProtocolSilently();
            SetBusy(true);
            try
            {
                var r = await _pm.OpenNapCatQrConsoleAsync(_settings, msg => SetStatus(msg));
                SetStatus(r.Message);
                if (!r.Ok) MessageBox.Show(this, r.Message, "独立终端扫码", MessageBoxButton.OK, MessageBoxImage.Warning);
            }
            finally { SetBusy(false); }
            await PollLiveStatusAsync();
        }

        private async Task StopProtocolOnlyAsync()
        {
            if (_busy) return;
            if (!_pm.IsProtocolManagedByUs)
            {
                MessageBox.Show(this, "当前协议端不是由启动器托管拉起的，请手动关闭原程序窗口。", "停止协议端", MessageBoxButton.OK, MessageBoxImage.Information);
                return;
            }
            SetBusy(true);
            try
            {
                var r = await _pm.StopProtocolAsync(false);
                SetStatus(r.Message);
            }
            finally { SetBusy(false); }
            await PollLiveStatusAsync();
        }

        private async Task StartRelayOnlyAsync()
        {
            if (_busy) return;
            await RunSelfCheckAsync();
            if (_lastReport == null || string.IsNullOrEmpty(_lastReport.EffectiveNodePath))
            {
                MessageBox.Show(this, "未找到可用的 Node.js 运行时。", "启动 Relay", MessageBoxButton.OK, MessageBoxImage.Warning);
                return;
            }
            SetBusy(true);
            try
            {
                string token = _store.GetEffectiveControlToken(_relayCfg);
                var r = await _pm.StartRelayAsync(_lastReport.EffectiveNodePath, _relayCfg.ControlPort, token, msg => SetStatus(msg));
                SetStatus(r.Message);
                if (!r.Ok) MessageBox.Show(this, r.Message, "启动 Relay", MessageBoxButton.OK, MessageBoxImage.Error);
                else _dirtyBanner.Visibility = Visibility.Collapsed;
            }
            finally { SetBusy(false); }
            await PollLiveStatusAsync();
        }

        private async Task StopRelayOnlyAsync()
        {
            if (_busy) return;
            SetBusy(true);
            try
            {
                string token = _store.GetEffectiveControlToken(_relayCfg);
                var r = await _pm.StopRelayAsync(_relayCfg.ControlPort, token);
                SetStatus(r.Message);
                _dirtyBanner.Visibility = Visibility.Collapsed;
            }
            finally { SetBusy(false); }
            await PollLiveStatusAsync();
        }

        private async Task RestartRelayAsync()
        {
            await StopRelayOnlyAsync();
            await StartRelayOnlyAsync();
        }

        // ---------- Live Polling & Tray Sync ----------

        private async Task PollLiveStatusAsync()
        {
            if (_exiting) return;
            try
            {
                string host, pq, err;
                int port;
                bool validUrl = RelayClient.ParseWsEndpoint(_settings.WsUrl, out host, out port, out pq, out err);
                bool portOpen = validUrl && await RelayClient.ProbeTcpPortAsync(host, port, 500);
                _lastPortListening = portOpen;

                int ctrlPort = _relayCfg != null ? _relayCfg.ControlPort : 3101;
                string token = _store.GetEffectiveControlToken(_relayCfg);
                HealthInfo health = await RelayClient.GetHealthAsync(ctrlPort, token);
                _lastHealth = health;
                UpdateDesktopSummary(health);

                _tbProtoAddr.Text = I18n.T("地址：", "Endpoint: ") + (_settings.WsUrl ?? "ws://127.0.0.1:3001");
                if (portOpen)
                {
                    string mode = _pm.IsProtocolManagedByUs
                        ? (I18n.IsEn
                            ? string.Format("Managed PID {0} · {1}", _pm.ManagedProtocolPid, _pm.IsProtocolSilent ? "Silent" : "Console")
                            : string.Format("托管 PID {0} · {1}", _pm.ManagedProtocolPid, _pm.IsProtocolSilent ? "无黑窗静默" : "独立终端"))
                        : I18n.T("外部运行 / 已接管", "External / Attached");
                    SetPill(_protoPill, _tbProtoPill, _protoDot, I18n.T("端口 " + port + " 就绪", "Port " + port + " Ready"), "Ok");
                    _tbProtoMeta.Text = mode;
                }
                else if (_pm.IsProtocolManagedByUs)
                {
                    SetPill(_protoPill, _tbProtoPill, _protoDot, I18n.T("等待端口…", "Waiting port..."), "Warn");
                    _tbProtoMeta.Text = I18n.IsEn
                        ? string.Format("Process alive PID {0}, waiting for {1}:{2}", _pm.ManagedProtocolPid, host, port)
                        : string.Format("进程存活 PID {0}，等待 {1}:{2} 就绪", _pm.ManagedProtocolPid, host, port);
                }
                else
                {
                    SetPill(_protoPill, _tbProtoPill, _protoDot, I18n.T("未启动", "Stopped"), "Idle");
                    _tbProtoMeta.Text = I18n.T("等待手动启动（无黑窗托管）", "Idle (silent managed mode)");
                }

                RefreshOverviewChannels(health, portOpen);

                TrayHealthState nextState;
                string tip;
                if (health.Reachable && health.Ok)
                {
                    var onlineNames = new List<string>();
                    var pendingNames = new List<string>();
                    bool obOn = (health.OneBot != null) ? health.OneBot.Enabled : health.OneBotEnabled;
                    bool obOk = (health.OneBot != null) ? health.OneBot.Connected : (portOpen && health.OneBotConnected);
                    if (obOn) { if (obOk) onlineNames.Add("QQ"); else pendingNames.Add(I18n.T("QQ重连中", "QQ reconnecting")); }
                    if (health.Feishu != null && health.Feishu.Enabled) { if (health.Feishu.Connected) onlineNames.Add(I18n.T("飞书", "Feishu")); else pendingNames.Add(I18n.T("飞书连接中", "Feishu connecting")); }
                    if (health.Discord != null && health.Discord.Enabled) { if (health.Discord.Connected) onlineNames.Add("Discord"); else pendingNames.Add(I18n.T("Discord连接中", "Discord connecting")); }
                    if (health.Telegram != null && health.Telegram.Enabled) { if (health.Telegram.Connected) onlineNames.Add("TG"); else pendingNames.Add(I18n.T("TG连接中", "TG connecting")); }

                    bool allGood = (pendingNames.Count == 0);
                    string chSummary = onlineNames.Count > 0
                        ? (I18n.T("在线：", "Online: ") + string.Join("/", onlineNames.ToArray()))
                        : (pendingNames.Count > 0 ? string.Join("/", pendingNames.ToArray()) : I18n.T("未启用通道", "No channels enabled"));
                    SetPill(_relayPill, _tbRelayPill, _relayDot, allGood ? I18n.T("控制面 :" + ctrlPort + " 正常", "API :" + ctrlPort + " OK") : pendingNames[0], allGood ? "Ok" : "Warn");
                    _tbRelayMeta.Text = I18n.IsEn
                        ? string.Format("PID {0} · {1} · Engine {2} · Tasks {3}", health.Pid, chSummary, health.DispatchHarness ?? "cc", health.RunningCount)
                        : string.Format("PID {0} · {1} · 引擎 {2} · 任务 {3}", health.Pid, chSummary, health.DispatchHarness ?? "cc", health.RunningCount);

                    nextState = allGood ? TrayHealthState.Healthy : TrayHealthState.StartingOrPartial;
                    tip = I18n.IsEn
                        ? string.Format("YuanRelay: {0} | Tasks {1}", chSummary, health.RunningCount)
                        : string.Format("YuanRelay: {0} | 任务{1}", chSummary, health.RunningCount);
                }
                else if (health.Reachable && health.HttpStatus == 403)
                {
                    SetPill(_relayPill, _tbRelayPill, _relayDot, "Token 403", "Err");
                    _tbRelayMeta.Text = I18n.T("控制面返回 403，请检查 controlToken", "Control API returned 403; check controlToken");
                    nextState = TrayHealthState.Error;
                    tip = I18n.T("YuanRelay: 控制面 Token 不匹配", "YuanRelay: Control token mismatch");
                }
                else
                {
                    SetPill(_relayPill, _tbRelayPill, _relayDot, I18n.T("未运行", "Stopped"), "Idle");
                    _tbRelayMeta.Text = I18n.IsEn
                        ? string.Format("Control API 127.0.0.1:{0} idle", ctrlPort)
                        : string.Format("控制面 127.0.0.1:{0} 待机", ctrlPort);
                    if (_lastReport != null && !_lastReport.CanStartAll)
                    {
                        nextState = TrayHealthState.Error;
                        tip = I18n.T("YuanRelay: 存在未就绪依赖", "YuanRelay: Missing dependencies");
                    }
                    else if (portOpen)
                    {
                        nextState = TrayHealthState.StartingOrPartial;
                        tip = I18n.T("YuanRelay: 仅协议端在线", "YuanRelay: Protocol online only");
                    }
                    else
                    {
                        nextState = TrayHealthState.Stopped;
                        tip = I18n.T("YuanRelay: 待机未启动", "YuanRelay: Idle");
                    }
                }

                UpdateHeroAndTray(nextState, tip);
            }
            catch { }
        }

        private void UpdateHeroAndTray(TrayHealthState state, string tip)
        {
            string kind;
            string heroTitle;
            string badgeText;
            switch (state)
            {
                case TrayHealthState.Healthy:
                    bool dispatchLive = (_lastHealth != null && _lastHealth.Reachable)
                        ? _lastHealth.DispatchEnabled
                        : (_relayCfg == null || _relayCfg.DispatchEnabled);
                    kind = "Ok";
                    heroTitle = dispatchLive
                        ? I18n.T("服务运行中 · 前台总台已值班", "Running · NL Dispatcher Active")
                        : I18n.T("服务运行中 · 纯 / 指令模式", "Running · Pure / Command Mode");
                    badgeText = I18n.T("● 全部就绪", "● Healthy");
                    break;
                case TrayHealthState.StartingOrPartial:
                    kind = "Warn";
                    heroTitle = I18n.T("部分在线 / 正在建立连接", "Partial / Connecting...");
                    badgeText = I18n.T("● 等待就绪", "● Connecting");
                    break;
                case TrayHealthState.Error:
                    kind = "Err";
                    heroTitle = I18n.T("检测到异常或缺失依赖", "Attention Needed");
                    badgeText = I18n.T("● 需要处理", "● Error");
                    break;
                default:
                    kind = "Idle";
                    heroTitle = I18n.T("待机中 · 确认状态后一键启动", "Idle · Ready to Start");
                    badgeText = I18n.T("● 待机未启动", "● Idle");
                    break;
            }
            _tbHeroTitle.Text = heroTitle;
            SetPill(_heroBadge, _tbHeroBadge, null, badgeText, kind);
            SetPill(_sidebarStatusPill, _tbSidebarStatusText, _navOverviewDot, badgeText, kind);
            UpdateVisualStars(state);
            UpdateNativeTray(state, tip);
        }

        private void UpdateVisualStars(TrayHealthState state)
        {
            string dotKey = state == TrayHealthState.Healthy ? "StatusOk"
                : (state == TrayHealthState.StartingOrPartial ? "StatusWarn"
                : (state == TrayHealthState.Error ? "StatusErr" : "StatusIdle"));
            Brush dotBrush = this.TryFindResource(dotKey) as Brush;
            if (_titleStarHost != null) _titleStarHost.Child = ThemeManager.CreateFourPointStarVisual(20, dotBrush);
            if (_sidebarStarHost != null) _sidebarStarHost.Child = ThemeManager.CreateFourPointStarVisual(26, dotBrush);
        }

        private Border CreateOverviewMiniTile(
            string key,
            string title,
            Dictionary<string, Ellipse> dots,
            Dictionary<string, Border> pills,
            Dictionary<string, TextBlock> pillTexts,
            Dictionary<string, TextBlock> subs,
            string targetTab)
        {
            var box = new Border
            {
                CornerRadius = new CornerRadius(9),
                Padding = new Thickness(10, 8, 10, 8),
                BorderThickness = new Thickness(1),
                Cursor = Cursors.Hand
            };
            box.SetResourceReference(Border.BackgroundProperty, "BgCard2");
            box.SetResourceReference(Border.BorderBrushProperty, "BorderSoft");
            box.MouseLeftButtonUp += (s, e) => SwitchTab(targetTab);

            var sp = new StackPanel();
            var top = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 0, 6) };
            var dot = new Ellipse { Width = 7, Height = 7, Margin = new Thickness(0, 0, 6, 0) };
            dot.SetResourceReference(Ellipse.FillProperty, "StatusIdle");
            var tbTitle = new TextBlock { Text = title, FontSize = 12, FontWeight = FontWeights.SemiBold, TextTrimming = TextTrimming.CharacterEllipsis };
            tbTitle.SetResourceReference(TextBlock.ForegroundProperty, "FgMain");
            top.Children.Add(dot);
            top.Children.Add(tbTitle);

            var pill = new Border { CornerRadius = new CornerRadius(7), Padding = new Thickness(6, 1.5, 6, 1.5), HorizontalAlignment = HorizontalAlignment.Left, Margin = new Thickness(0, 0, 0, 4) };
            pill.SetResourceReference(Border.BackgroundProperty, "PillIdleBg");
            var tbPill = new TextBlock { Text = I18n.T("检测中…", "Checking..."), FontSize = 11, FontWeight = FontWeights.Medium };
            tbPill.SetResourceReference(TextBlock.ForegroundProperty, "StatusIdle");
            pill.Child = tbPill;

            var tbSub = new TextBlock { Text = "—", FontSize = 10.5, TextTrimming = TextTrimming.CharacterEllipsis };
            tbSub.SetResourceReference(TextBlock.ForegroundProperty, "FgMuted");

            sp.Children.Add(top);
            sp.Children.Add(pill);
            sp.Children.Add(tbSub);
            box.Child = sp;

            dots[key] = dot;
            pills[key] = pill;
            pillTexts[key] = tbPill;
            subs[key] = tbSub;
            return box;
        }

        private void RefreshOverviewChannels(HealthInfo health, bool portOpen)
        {
            if (_ovChPills.Count == 0) return;
            bool relayLive = (health != null && health.Reachable && health.Ok);

            UpdateOneChannelTile("feishu",
                _relayCfg != null && _relayCfg.FeishuEnabled,
                relayLive ? health.Feishu : null,
                _relayCfg != null ? _relayCfg.FeishuAllowUsers.Count : 0,
                I18n.T("WS 长连接", "Official WS"));

            UpdateOneChannelTile("discord",
                _relayCfg != null && _relayCfg.DiscordEnabled,
                relayLive ? health.Discord : null,
                _relayCfg != null ? _relayCfg.DiscordAllowUsers.Count : 0,
                "Gateway v10");

            ChannelHealth obCh = null;
            if (relayLive)
            {
                obCh = health.OneBot ?? new ChannelHealth
                {
                    Enabled = health.OneBotEnabled,
                    Connected = portOpen && health.OneBotConnected,
                    RetryCount = health.OneBotRetryCount
                };
            }
            UpdateOneChannelTile("onebot",
                _relayCfg == null || _relayCfg.OneBotEnabled,
                obCh,
                _relayCfg != null ? _relayCfg.OneBotAllowUsers.Count : 0,
                portOpen ? I18n.T("WS 端口就绪", "WS Port Ready") : "NapCat/WS");

            UpdateOneChannelTile("telegram",
                _relayCfg != null && _relayCfg.TelegramEnabled,
                relayLive ? health.Telegram : null,
                _relayCfg != null ? _relayCfg.TelegramAllowUsers.Count : 0,
                I18n.T("长轮询 Beta", "Long Poll Beta"));
        }

        private void UpdateOneChannelTile(string key, bool cfgEnabled, ChannelHealth live, int allowCount, string protoHint)
        {
            Border pill; TextBlock tbPill; Ellipse dot; TextBlock tbSub;
            if (!_ovChPills.TryGetValue(key, out pill)) return;
            tbPill = _ovChPillTexts[key];
            dot = _ovChDots[key];
            tbSub = _ovChSubs[key];

            bool enabled = (live != null) ? live.Enabled : cfgEnabled;
            if (!enabled)
            {
                SetPill(pill, tbPill, dot, I18n.T("未启用", "Off"), "Idle");
                tbSub.Text = protoHint;
                return;
            }
            if (live != null)
            {
                if (live.Connected)
                {
                    SetPill(pill, tbPill, dot, I18n.T("已连接", "Connected"), "Ok");
                    tbSub.Text = allowCount > 0 ? I18n.T("白名单 " + allowCount + " 人", allowCount + " allowed") : I18n.T("未设白名单", "No allowlist");
                }
                else if (!string.IsNullOrEmpty(live.LastError))
                {
                    SetPill(pill, tbPill, dot, I18n.T("连接异常", "Error"), "Err");
                    tbSub.Text = live.LastError;
                }
                else
                {
                    SetPill(pill, tbPill, dot, live.RetryCount > 0 ? I18n.T("重连中(" + live.RetryCount + ")", "Retry (" + live.RetryCount + ")") : I18n.T("连接中…", "Connecting..."), "Warn");
                    tbSub.Text = protoHint;
                }
            }
            else
            {
                SetPill(pill, tbPill, dot, I18n.T("已启用 · 待机", "Enabled · Idle"), "Ok");
                tbSub.Text = allowCount > 0 ? I18n.T("白名单 " + allowCount + " 人", allowCount + " allowed") : protoHint;
            }
        }

        private void RefreshOverviewEngines(CheckReport report)
        {
            if (_ovEngPills.Count == 0 || report == null || report.Items == null) return;
            var byKey = new Dictionary<string, CheckItem>();
            foreach (var it in report.Items)
            {
                if (it != null && !string.IsNullOrEmpty(it.Key)) byKey[it.Key] = it;
            }

            string[] keys = new string[] { "claude", "dsh", "agy", "codex", "opencode" };
            for (int i = 0; i < keys.Length; i++)
            {
                string k = keys[i];
                Border pill;
                if (!_ovEngPills.TryGetValue(k, out pill)) continue;
                TextBlock tbPill = _ovEngPillTexts[k];
                Ellipse dot = _ovEngDots[k];
                TextBlock tbSub = _ovEngSubs[k];

                CheckItem it;
                if (!byKey.TryGetValue(k, out it))
                {
                    SetPill(pill, tbPill, dot, I18n.T("未知", "Unknown"), "Idle");
                    tbSub.Text = "—";
                    continue;
                }

                bool found = !string.IsNullOrEmpty(it.ResolvedPath);
                if (it.Status == CheckStatus.Ok)
                {
                    SetPill(pill, tbPill, dot, I18n.T("✓ 已找到 · 启用", "✓ Found · On"), "Ok");
                    tbSub.Text = string.IsNullOrEmpty(it.Source) ? I18n.T("就绪", "Ready") : it.Source;
                }
                else if (it.Status == CheckStatus.Disabled)
                {
                    if (found)
                    {
                        SetPill(pill, tbPill, dot, I18n.T("○ 已找到 · 未启", "○ Found · Off"), "Idle");
                        tbSub.Text = string.IsNullOrEmpty(it.Source) ? I18n.T("可一键启用", "Click to enable") : it.Source;
                    }
                    else
                    {
                        SetPill(pill, tbPill, dot, I18n.T("✗ 未找到", "✗ Not Found"), "Idle");
                        tbSub.Text = I18n.T("本机未检测到", "Not detected");
                    }
                }
                else if (it.Status == CheckStatus.Warn)
                {
                    SetPill(pill, tbPill, dot, found ? I18n.T("! 需检查", "! Check") : I18n.T("✗ 未找到", "✗ Not Found"), "Warn");
                    tbSub.Text = found ? (it.Source ?? I18n.T("检查配置", "Check config")) : I18n.T("已启用但缺路径", "Missing path");
                }
                else
                {
                    SetPill(pill, tbPill, dot, found ? I18n.T("✗ 配置异常", "✗ Error") : I18n.T("✗ 未找到", "✗ Not Found"), "Err");
                    tbSub.Text = found ? (it.Source ?? I18n.T("请排查", "Inspect")) : I18n.T("必需项缺失", "Required missing");
                }
                if (pill.Parent is StackPanel && ((StackPanel)pill.Parent).Parent is Border)
                {
                    ((Border)((StackPanel)pill.Parent).Parent).ToolTip = it.Detail ?? "";
                }
            }
        }

        private void SetPill(Border pill, TextBlock tb, Ellipse dot, string text, string kind)
        {
            string bg = "Pill" + kind + "Bg";
            string fg = "Status" + kind;
            pill.SetResourceReference(Border.BackgroundProperty, bg);
            tb.SetResourceReference(TextBlock.ForegroundProperty, fg);
            tb.Text = text;
            if (dot != null) dot.SetResourceReference(Ellipse.FillProperty, fg);
        }

        // ---------- Native Win32 Tray ----------

        private void InitializeTrayMenu()
        {
            _trayMenu = new System.Windows.Forms.ContextMenuStrip();
            _miStatusHeader = new System.Windows.Forms.ToolStripMenuItem(I18n.T("YuanRelay：待机", "YuanRelay: Idle")) { Enabled = false };
            _trayMenu.Items.Add(_miStatusHeader);
            _trayMenu.Items.Add(new System.Windows.Forms.ToolStripSeparator());
            _trayMenu.Items.Add(I18n.T("打开主界面", "Open Window"), null, (s, e) => Dispatcher.BeginInvoke(new Action(RestoreFromTray)));
            _trayMenu.Items.Add(I18n.T("一键启动全部", "Start All"), null, (s, e) => Dispatcher.BeginInvoke(new Action(async () => await StartAllAsync())));
            _trayMenu.Items.Add(I18n.T("停止全部", "Stop All"), null, (s, e) => Dispatcher.BeginInvoke(new Action(async () => await StopAllAsync())));
            _trayMenu.Items.Add(I18n.T("重启 Relay", "Restart Relay"), null, (s, e) => Dispatcher.BeginInvoke(new Action(async () => await RestartRelayAsync())));
            _trayMenu.Items.Add(new System.Windows.Forms.ToolStripSeparator());
            _trayMenu.Items.Add(I18n.T("打开协议端 WebUI", "Open Protocol WebUI"), null, (s, e) => Dispatcher.BeginInvoke(new Action(OpenProtocolWebUi)));
            _trayMenu.Items.Add(I18n.T("独立终端扫码 (NapCat)", "QR Console (NapCat)"), null, (s, e) => Dispatcher.BeginInvoke(new Action(async () => await OpenNapCatQrConsoleAsync())));
            _trayMenu.Items.Add(I18n.T("打开 relay.log", "Open relay.log"), null, (s, e) => OpenPathInShell(_store.RelayLogPath));
            _trayMenu.Items.Add(I18n.T("打开项目目录", "Open Project Folder"), null, (s, e) => OpenPathInShell(_store.RootDir));
            _trayMenu.Items.Add(new System.Windows.Forms.ToolStripSeparator());
            _trayMenu.Items.Add(I18n.T("退出程序", "Exit"), null, (s, e) => Dispatcher.BeginInvoke(new Action(async () => await ExitApplicationAsync())));
        }

        private void InitNativeTray(string reason)
        {
            try
            {
                IntPtr hwnd = new WindowInteropHelper(this).Handle;
                if (_trayIcon == null)
                {
                    string exePath = Assembly.GetExecutingAssembly().Location;
                    _trayIcon = new NativeTrayIcon(hwnd, exePath, _trayMenu);
                    _trayIcon.DoubleClicked += () => Dispatcher.BeginInvoke(new Action(RestoreFromTray));
                }
                UpdateNativeTray(_currentTrayState, "YuanRelay：待机");
                UpdateTrayStatusText();
            }
            catch { }
        }

        private void UpdateNativeTray(TrayHealthState state, string tip)
        {
            if (_miStatusHeader != null) _miStatusHeader.Text = tip;
            bool iconChanged = (_currentIcon == null || state != _currentTrayState);
            if (iconChanged)
            {
                _currentTrayState = state;
                System.Drawing.Icon next = IconFactory.CreateStatusIcon(state, _store.RootDir);
                System.Drawing.Icon prev = _currentIcon;
                _currentIcon = next;
                try
                {
                    this.Icon = Imaging.CreateBitmapSourceFromHIcon(next.Handle, Int32Rect.Empty, BitmapSizeOptions.FromEmptyOptions());
                }
                catch { }
                if (_trayIcon != null) _trayIcon.AddOrUpdate(next, tip);
                if (prev != null) prev.Dispose();
            }
            else if (_trayIcon != null)
            {
                _trayIcon.AddOrUpdate(_currentIcon, tip);
            }
            UpdateTrayStatusText();
        }

        private void UpdateTrayStatusText()
        {
            if (_tbSidebarTrayStatus == null || _trayIcon == null) return;
            _tbSidebarTrayStatus.Text = _trayIcon.IsAdded ? I18n.T("✓ 已注册 · YR 图标", "✓ Active · YR Icon") : ("✗ " + _trayIcon.LastStatus);
            _tbSidebarTrayStatus.SetResourceReference(TextBlock.ForegroundProperty, _trayIcon.IsAdded ? "StatusOk" : "StatusErr");
        }

        // ---------- Lifecycle, Wake, Power, Exit ----------

        private void OnProcessUnexpectedExit(string which)
        {
            if (_exiting) return;
            Dispatcher.BeginInvoke(new Action(async () =>
            {
                string name = (which == "protocol") ? "协议端" : "Relay";
                if (_trayIcon != null) _trayIcon.ShowBalloon("YuanRelay 进程异常退出", name + " 意外退出，请在「实时控制台」查看输出。", System.Windows.Forms.ToolTipIcon.Warning);
                SetStatus(name + " 意外退出");
                await PollLiveStatusAsync();

                if (_settings.AutoRestart && (DateTime.UtcNow - _lastAutoRestartUtc).TotalSeconds >= 10)
                {
                    _lastAutoRestartUtc = DateTime.UtcNow;
                    if (which == "relay") await StartRelayOnlyAsync();
                    else await StartProtocolOnlyAsync();
                }
            }));
        }

        private void OnPowerModeChanged(object sender, PowerModeChangedEventArgs e)
        {
            if (e.Mode == PowerModes.Resume && !_exiting)
            {
                Dispatcher.BeginInvoke(new Action(async () =>
                {
                    SetStatus("检测到系统唤醒，正在重新检查连接…");
                    await Task.Delay(2000);
                    await PollLiveStatusAsync();
                }));
            }
        }

        private void OnSessionEnding(object sender, SessionEndingEventArgs e)
        {
            _exiting = true;
            try
            {
                _pm.SetPreventSleep(false);
                if (_relayCfg != null)
                {
                    string token = _store.GetEffectiveControlToken(_relayCfg);
                    RelayClient.RequestShutdownAsync(_relayCfg.ControlPort, token).Wait(2500);
                }
                if (_pm.IsProtocolManagedByUs) _pm.StopProtocolAsync(false).Wait(2500);
            }
            catch { }
        }

        private void OnWindowClosing(object sender, System.ComponentModel.CancelEventArgs e)
        {
            if (!_exiting)
            {
                e.Cancel = true;
                HideToTray();
                return;
            }
            CleanupOnExit();
        }

        private void HideToTray()
        {
            if (_trayIcon == null || !_trayIcon.IsAdded) InitNativeTray("HideToTray");
            if (_trayIcon == null || !_trayIcon.IsAdded)
            {
                this.WindowState = WindowState.Minimized;
                MessageBox.Show(this, "托盘注册失败：" + (_trayIcon != null ? _trayIcon.LastStatus : "未初始化") + "\n已最小化到任务栏。", "托盘异常", MessageBoxButton.OK, MessageBoxImage.Warning);
                return;
            }
            this.Hide();
            if (!_trayHintShown)
            {
                _trayHintShown = true;
                _trayIcon.ShowBalloon("YuanRelay", I18n.T("已收进系统托盘（YR 图标），双击图标或再点 EXE 可唤回。", "Minimized to system tray (YR icon). Double-click icon to restore."), System.Windows.Forms.ToolTipIcon.Info);
            }
        }

        private void RestoreFromTray()
        {
            this.ShowInTaskbar = true;
            this.Show();
            if (this.WindowState == WindowState.Minimized) this.WindowState = WindowState.Normal;
            this.Topmost = true;
            this.Topmost = false;
            this.Activate();
        }

        private void StartWakeListener()
        {
            if (_wakeEvent == null) return;
            var t = new Thread(() =>
            {
                while (!_exiting)
                {
                    try
                    {
                        if (!_wakeEvent.WaitOne(500)) continue;
                        if (_exiting) break;
                        Dispatcher.BeginInvoke(new Action(RestoreFromTray));
                    }
                    catch { break; }
                }
            });
            t.IsBackground = true;
            t.Start();
        }

        private async Task ExitApplicationAsync()
        {
            if (_exiting) return;
            bool relayRunning = (_lastHealth != null && _lastHealth.Reachable && _lastHealth.Ok) || _pm.ManagedRelayPid > 0;
            bool protoManaged = _pm.IsProtocolManagedByUs;

            if (relayRunning || protoManaged)
            {
                string prompt = I18n.IsEn
                    ? ("Exit YuanRelay?\n\nThis will gracefully stop Relay" + (protoManaged ? " and the managed protocol process tree." : " (external protocol stays running)."))
                    : ("确定退出 YuanRelay 吗？\n\n退出将优雅停止 Relay" + (protoManaged ? " 以及由启动器托管的协议端进程树。" : "（外部协议端保持运行）。"));
                if (MessageBox.Show(this, prompt, I18n.T("退出确认", "Confirm Exit"), MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes)
                {
                    return;
                }
            }

            _exiting = true;
            _pollTimer.Stop();
            SetBusy(true);
            SetStatus(I18n.T("正在优雅退出…", "Shutting down gracefully..."));
            try
            {
                if (relayRunning)
                {
                    string token = _store.GetEffectiveControlToken(_relayCfg);
                    await _pm.StopRelayAsync(_relayCfg.ControlPort, token);
                }
                if (protoManaged)
                {
                    await _pm.StopProtocolAsync(false);
                }
            }
            catch { }
            CleanupOnExit();
            Application.Current.Shutdown();
        }

        private void CleanupOnExit()
        {
            try { SystemEvents.PowerModeChanged -= OnPowerModeChanged; } catch { }
            try { SystemEvents.SessionEnding -= OnSessionEnding; } catch { }
            try { if (_pollTimer != null) _pollTimer.Stop(); } catch { }
            try { _pm.Dispose(); } catch { }
            try { if (_trayIcon != null) _trayIcon.Dispose(); } catch { }
            try { if (_currentIcon != null) _currentIcon.Dispose(); } catch { }
        }

        // ---------- Styled Control Factories & Utilities ----------

        private Border CreateCard()
        {
            var b = new Border { CornerRadius = new CornerRadius(14), Padding = new Thickness(15), BorderThickness = new Thickness(1) };
            b.SetResourceReference(Border.BackgroundProperty, "BgCard");
            b.SetResourceReference(Border.BorderBrushProperty, "BorderMain");
            return b;
        }

        private Button CreateFlatButton(string text, double radius)
        {
            var btn = new Button
            {
                Content = text,
                Padding = new Thickness(11, 5, 11, 5),
                FontSize = 12,
                FontWeight = FontWeights.Medium,
                BorderThickness = new Thickness(1),
                Cursor = Cursors.Hand
            };
            btn.SetResourceReference(Button.BackgroundProperty, "BgCard2");
            btn.SetResourceReference(Button.ForegroundProperty, "FgMain");
            btn.SetResourceReference(Button.BorderBrushProperty, "BorderMain");
            btn.Template = CreateRoundedButtonTemplate(new CornerRadius(radius));
            return btn;
        }

        private Button CreatePrimaryButton(string text)
        {
            var btn = new Button
            {
                Content = text,
                Padding = new Thickness(18, 8, 18, 8),
                FontSize = 13,
                FontWeight = FontWeights.SemiBold,
                Foreground = Brushes.White,
                BorderThickness = new Thickness(0),
                Cursor = Cursors.Hand
            };
            btn.SetResourceReference(Button.BackgroundProperty, "YuanGrad");
            btn.Template = CreateRoundedButtonTemplate(new CornerRadius(10));
            return btn;
        }

        private Button CreateDangerButton(string text)
        {
            var btn = new Button
            {
                Content = text,
                Padding = new Thickness(14, 8, 14, 8),
                FontSize = 12.5,
                FontWeight = FontWeights.SemiBold,
                BorderThickness = new Thickness(1),
                Cursor = Cursors.Hand
            };
            btn.SetResourceReference(Button.BackgroundProperty, "PillErrBg");
            btn.SetResourceReference(Button.ForegroundProperty, "StatusErr");
            btn.SetResourceReference(Button.BorderBrushProperty, "StatusErr");
            btn.Template = CreateRoundedButtonTemplate(new CornerRadius(10));
            return btn;
        }

        private static ControlTemplate CreateRoundedButtonTemplate(CornerRadius radius)
        {
            var tpl = new ControlTemplate(typeof(Button));
            var border = new FrameworkElementFactory(typeof(Border));
            border.Name = "bd";
            border.SetValue(Border.CornerRadiusProperty, radius);
            border.SetBinding(Border.BackgroundProperty, new System.Windows.Data.Binding("Background") { RelativeSource = System.Windows.Data.RelativeSource.TemplatedParent });
            border.SetBinding(Border.BorderBrushProperty, new System.Windows.Data.Binding("BorderBrush") { RelativeSource = System.Windows.Data.RelativeSource.TemplatedParent });
            border.SetBinding(Border.BorderThicknessProperty, new System.Windows.Data.Binding("BorderThickness") { RelativeSource = System.Windows.Data.RelativeSource.TemplatedParent });
            border.SetBinding(Border.PaddingProperty, new System.Windows.Data.Binding("Padding") { RelativeSource = System.Windows.Data.RelativeSource.TemplatedParent });

            var cp = new FrameworkElementFactory(typeof(ContentPresenter));
            cp.SetValue(ContentPresenter.HorizontalAlignmentProperty, HorizontalAlignment.Center);
            cp.SetValue(ContentPresenter.VerticalAlignmentProperty, VerticalAlignment.Center);
            border.AppendChild(cp);
            tpl.VisualTree = border;

            var hoverTrigger = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
            hoverTrigger.Setters.Add(new Setter(UIElement.OpacityProperty, 0.88, "bd"));
            tpl.Triggers.Add(hoverTrigger);

            var disTrigger = new Trigger { Property = UIElement.IsEnabledProperty, Value = false };
            disTrigger.Setters.Add(new Setter(UIElement.OpacityProperty, 0.45, "bd"));
            tpl.Triggers.Add(disTrigger);
            return tpl;
        }

        private TextBox CreateTextBox()
        {
            var tb = new TextBox
            {
                Padding = new Thickness(8, 6, 8, 6),
                FontSize = 12.5,
                BorderThickness = new Thickness(1),
                VerticalContentAlignment = VerticalAlignment.Center
            };
            tb.SetResourceReference(TextBox.BackgroundProperty, "BgCard2");
            tb.SetResourceReference(TextBox.ForegroundProperty, "FgMain");
            tb.SetResourceReference(TextBox.BorderBrushProperty, "BorderMain");
            tb.SetResourceReference(TextBox.CaretBrushProperty, "FgMain");
            return tb;
        }

        private void StyleComboBox(ComboBox cb)
        {
            cb.SetResourceReference(ComboBox.BackgroundProperty, "BgCard2");
            cb.SetResourceReference(ComboBox.ForegroundProperty, "FgMain");
            cb.SetResourceReference(ComboBox.BorderBrushProperty, "BorderMain");

            const string cbTemplateXaml =
                "<ControlTemplate xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation'" +
                "                 xmlns:x='http://schemas.microsoft.com/winfx/2006/xaml'" +
                "                 TargetType='ComboBox'>" +
                "  <Grid x:Name='templateRoot' SnapsToDevicePixels='True'>" +
                "    <Border x:Name='mainBorder'" +
                "            CornerRadius='7'" +
                "            Background='{DynamicResource BgCard2}'" +
                "            BorderBrush='{DynamicResource BorderMain}'" +
                "            BorderThickness='1'>" +
                "      <Grid>" +
                "        <Grid.ColumnDefinitions>" +
                "          <ColumnDefinition Width='*' />" +
                "          <ColumnDefinition Width='28' />" +
                "        </Grid.ColumnDefinitions>" +
                "        <ToggleButton x:Name='toggleButton'" +
                "                      Grid.ColumnSpan='2'" +
                "                      Focusable='False'" +
                "                      IsChecked='{Binding IsDropDownOpen, Mode=TwoWay, RelativeSource={RelativeSource TemplatedParent}}'" +
                "                      ClickMode='Press'" +
                "                      Cursor='Hand'>" +
                "          <ToggleButton.Template>" +
                "            <ControlTemplate TargetType='ToggleButton'>" +
                "              <Border Background='Transparent'>" +
                "                <Grid>" +
                "                  <Grid.ColumnDefinitions>" +
                "                    <ColumnDefinition Width='*' />" +
                "                    <ColumnDefinition Width='28' />" +
                "                  </Grid.ColumnDefinitions>" +
                "                  <Border x:Name='arrowHost' Grid.Column='1' Background='Transparent' CornerRadius='0,6,6,0'>" +
                "                    <Path x:Name='arrow'" +
                "                          Data='M 0 0 L 4.5 4.5 L 9 0 Z'" +
                "                          Fill='{DynamicResource FgSub}'" +
                "                          HorizontalAlignment='Center'" +
                "                          VerticalAlignment='Center' />" +
                "                  </Border>" +
                "                </Grid>" +
                "              </Border>" +
                "              <ControlTemplate.Triggers>" +
                "                <Trigger Property='IsMouseOver' Value='True'>" +
                "                  <Setter TargetName='arrowHost' Property='Background' Value='{DynamicResource BgHover}' />" +
                "                  <Setter TargetName='arrow' Property='Fill' Value='{DynamicResource FgMain}' />" +
                "                </Trigger>" +
                "              </ControlTemplate.Triggers>" +
                "            </ControlTemplate>" +
                "          </ToggleButton.Template>" +
                "        </ToggleButton>" +
                "        <ContentPresenter x:Name='ContentSite'" +
                "                          Grid.Column='0'" +
                "                          IsHitTestVisible='False'" +
                "                          Content='{TemplateBinding SelectionBoxItem}'" +
                "                          ContentTemplate='{TemplateBinding SelectionBoxItemTemplate}'" +
                "                          Margin='10,0,4,0'" +
                "                          VerticalAlignment='Center'" +
                "                          HorizontalAlignment='Left'" +
                "                          TextElement.Foreground='{DynamicResource FgMain}' />" +
                "        <TextBox x:Name='PART_EditableTextBox'" +
                "                 Grid.Column='0'" +
                "                 Visibility='Collapsed'" +
                "                 Padding='8,0,2,0'" +
                "                 VerticalContentAlignment='Center'" +
                "                 HorizontalAlignment='Stretch'" +
                "                 VerticalAlignment='Stretch'" +
                "                 Background='Transparent'" +
                "                 Foreground='{DynamicResource FgMain}'" +
                "                 CaretBrush='{DynamicResource FgMain}'" +
                "                 SelectionBrush='{DynamicResource AccentIndigo}'" +
                "                 BorderThickness='0'" +
                "                 IsReadOnly='{TemplateBinding IsReadOnly}'" +
                "                 Focusable='True'>" +
                "          <TextBox.Template>" +
                "            <ControlTemplate TargetType='TextBox'>" +
                "              <Border Background='Transparent' Padding='{TemplateBinding Padding}'>" +
                "                <ScrollViewer x:Name='PART_ContentHost'" +
                "                              Focusable='False'" +
                "                              VerticalAlignment='Center'" +
                "                              HorizontalScrollBarVisibility='Hidden'" +
                "                              VerticalScrollBarVisibility='Hidden'" +
                "                              Background='Transparent' />" +
                "              </Border>" +
                "            </ControlTemplate>" +
                "          </TextBox.Template>" +
                "        </TextBox>" +
                "      </Grid>" +
                "    </Border>" +
                "    <Popup x:Name='PART_Popup'" +
                "           AllowsTransparency='True'" +
                "           Placement='Bottom'" +
                "           PlacementTarget='{Binding ElementName=mainBorder}'" +
                "           IsOpen='{TemplateBinding IsDropDownOpen}'" +
                "           PopupAnimation='Slide'" +
                "           Focusable='False'>" +
                "      <Border x:Name='dropDownBorder'" +
                "              MinWidth='{Binding ActualWidth, ElementName=mainBorder}'" +
                "              MaxHeight='{TemplateBinding MaxDropDownHeight}'" +
                "              Margin='0,4,0,0'" +
                "              Padding='4'" +
                "              CornerRadius='8'" +
                "              Background='{DynamicResource BgCard}'" +
                "              BorderBrush='{DynamicResource BorderMain}'" +
                "              BorderThickness='1'>" +
                "        <ScrollViewer x:Name='DropDownScrollViewer'" +
                "                      CanContentScroll='True'" +
                "                      HorizontalScrollBarVisibility='Auto'" +
                "                      VerticalScrollBarVisibility='Auto'>" +
                "          <ItemsPresenter KeyboardNavigation.DirectionalNavigation='Contained'" +
                "                          SnapsToDevicePixels='{TemplateBinding SnapsToDevicePixels}' />" +
                "        </ScrollViewer>" +
                "      </Border>" +
                "    </Popup>" +
                "  </Grid>" +
                "  <ControlTemplate.Triggers>" +
                "    <Trigger Property='IsEditable' Value='True'>" +
                "      <Setter TargetName='PART_EditableTextBox' Property='Visibility' Value='Visible' />" +
                "      <Setter TargetName='ContentSite' Property='Visibility' Value='Collapsed' />" +
                "    </Trigger>" +
                "    <Trigger Property='IsMouseOver' Value='True'>" +
                "      <Setter TargetName='mainBorder' Property='BorderBrush' Value='{DynamicResource AccentIndigo}' />" +
                "    </Trigger>" +
                "    <Trigger Property='IsKeyboardFocusWithin' Value='True'>" +
                "      <Setter TargetName='mainBorder' Property='BorderBrush' Value='{DynamicResource AccentIndigo}' />" +
                "    </Trigger>" +
                "    <Trigger Property='IsDropDownOpen' Value='True'>" +
                "      <Setter TargetName='mainBorder' Property='BorderBrush' Value='{DynamicResource AccentIndigo}' />" +
                "    </Trigger>" +
                "    <Trigger Property='IsEnabled' Value='False'>" +
                "      <Setter TargetName='templateRoot' Property='Opacity' Value='0.48' />" +
                "    </Trigger>" +
                "  </ControlTemplate.Triggers>" +
                "</ControlTemplate>";

            const string itemStyleXaml =
                "<Style xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation'" +
                "       xmlns:x='http://schemas.microsoft.com/winfx/2006/xaml'" +
                "       TargetType='ComboBoxItem'>" +
                "  <Setter Property='Foreground' Value='{DynamicResource FgMain}' />" +
                "  <Setter Property='Background' Value='Transparent' />" +
                "  <Setter Property='Padding' Value='8,6,8,6' />" +
                "  <Setter Property='Cursor' Value='Hand' />" +
                "  <Setter Property='Template'>" +
                "    <Setter.Value>" +
                "      <ControlTemplate TargetType='ComboBoxItem'>" +
                "        <Border x:Name='bd'" +
                "                CornerRadius='5'" +
                "                Background='{TemplateBinding Background}'" +
                "                Padding='{TemplateBinding Padding}'" +
                "                SnapsToDevicePixels='True'>" +
                "          <ContentPresenter HorizontalAlignment='{TemplateBinding HorizontalContentAlignment}'" +
                "                            VerticalAlignment='{TemplateBinding VerticalContentAlignment}' />" +
                "        </Border>" +
                "        <ControlTemplate.Triggers>" +
                "          <Trigger Property='IsHighlighted' Value='True'>" +
                "            <Setter TargetName='bd' Property='Background' Value='{DynamicResource BgHover}' />" +
                "          </Trigger>" +
                "          <Trigger Property='IsSelected' Value='True'>" +
                "            <Setter TargetName='bd' Property='Background' Value='{DynamicResource BgCard2}' />" +
                "            <Setter Property='Foreground' Value='{DynamicResource AccentGold}' />" +
                "          </Trigger>" +
                "        </ControlTemplate.Triggers>" +
                "      </ControlTemplate>" +
                "    </Setter.Value>" +
                "  </Setter>" +
                "</Style>";

            cb.Template = (ControlTemplate)System.Windows.Markup.XamlReader.Parse(cbTemplateXaml);
            cb.ItemContainerStyle = (Style)System.Windows.Markup.XamlReader.Parse(itemStyleXaml);
        }

        private static BitmapImage LoadEmbeddedAvatar()
        {
            try
            {
                using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("avatar.jpg"))
                {
                    if (s == null) return null;
                    var bmp = new BitmapImage();
                    bmp.BeginInit();
                    bmp.CacheOption = BitmapCacheOption.OnLoad;
                    bmp.StreamSource = s;
                    bmp.EndInit();
                    bmp.Freeze();
                    return bmp;
                }
            }
            catch { return null; }
        }

        private void MarkConfigChangedIfRelayRunning()
        {
            if ((_lastHealth != null && _lastHealth.Reachable && _lastHealth.Ok) || _pm.ManagedRelayPid > 0)
            {
                _dirtyBanner.Visibility = Visibility.Visible;
            }
        }

        private void SetBusy(bool busy)
        {
            _busy = busy;
            _btnStartAll.IsEnabled = !busy && (_lastReport != null && _lastReport.CanStartAll);
            _btnStopAll.IsEnabled = !busy;
            _btnStartProto.IsEnabled = !busy;
            _btnStopProto.IsEnabled = !busy;
            _btnQrScan.IsEnabled = !busy;
            _btnStartRelay.IsEnabled = !busy;
            _btnStopRelay.IsEnabled = !busy;
            _btnRestartRelay.IsEnabled = !busy;
        }

        private void SetStatus(string text)
        {
            if (!Dispatcher.CheckAccess())
            {
                Dispatcher.BeginInvoke(new Action(() => SetStatus(text)));
                return;
            }
            _tbFooterStatus.Text = "◈ " + (text ?? "");
        }

        private void LaunchSetupWizard()
        {
            string script = System.IO.Path.Combine(_store.RootDir, "tools", "setup.ps1");
            if (!File.Exists(script))
            {
                MessageBox.Show(this, "未找到 " + script, "初始化向导", MessageBoxButton.OK, MessageBoxImage.Warning);
                return;
            }
            try
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = "powershell.exe",
                    Arguments = "-NoProfile -NoExit -File \"" + script + "\"",
                    WorkingDirectory = _store.RootDir,
                    UseShellExecute = true
                });
                SetStatus("已打开 setup.ps1 窗口，完成后点击「重新自检」");
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "打开 setup.ps1 失败：" + ex.Message, "初始化向导", MessageBoxButton.OK, MessageBoxImage.Error);
            }
        }

        private void OpenPathInShell(string path)
        {
            if (string.IsNullOrEmpty(path) || (!File.Exists(path) && !Directory.Exists(path)))
            {
                MessageBox.Show(this, "路径尚不存在：" + path, "打开失败", MessageBoxButton.OK, MessageBoxImage.Information);
                return;
            }
            try { Process.Start(new ProcessStartInfo { FileName = path, UseShellExecute = true }); }
            catch (Exception ex) { MessageBox.Show(this, "无法打开：" + ex.Message, "打开失败", MessageBoxButton.OK, MessageBoxImage.Error); }
        }

        private string PickFile(string title, string filter)
        {
            using (var dlg = new System.Windows.Forms.OpenFileDialog())
            {
                dlg.Title = title;
                dlg.Filter = filter;
                dlg.CheckFileExists = true;
                return dlg.ShowDialog() == System.Windows.Forms.DialogResult.OK ? dlg.FileName : null;
            }
        }

        private string PickFolder(string description, string initial)
        {
            using (var dlg = new System.Windows.Forms.FolderBrowserDialog())
            {
                dlg.Description = description;
                if (!string.IsNullOrWhiteSpace(initial) && Directory.Exists(initial)) dlg.SelectedPath = initial;
                return dlg.ShowDialog() == System.Windows.Forms.DialogResult.OK ? dlg.SelectedPath : null;
            }
        }
    }
}
