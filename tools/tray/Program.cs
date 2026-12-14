using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows;

namespace ProjectYuanTray
{
    internal static class Program
    {
        private static readonly IntPtr DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = new IntPtr(-4);

        [DllImport("user32.dll")]
        private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        private static void Main(string[] args)
        {
            string rootDir = ResolveProjectRoot();
            string diagPath = Path.Combine(rootDir, "data", "tray-diag.log");
            Action<string> trace = msg =>
            {
                try
                {
                    string d = Path.GetDirectoryName(diagPath);
                    if (!Directory.Exists(d)) Directory.CreateDirectory(d);
                    File.AppendAllText(diagPath, string.Format("[{0:HH:mm:ss.fff}] [Main] {1}{2}", DateTime.Now, msg, Environment.NewLine), new UTF8Encoding(false));
                }
                catch { }
            };

            try
            {
                trace("Start WPF rootDir=" + rootDir);
                EnableDpiAwareness();
                System.Windows.Forms.Application.EnableVisualStyles();

                string idHash = BuildDirectoryHash(rootDir);
                string mutexName = "Local\\ProjectYuanTray_" + idHash;
                string wakeEventName = "Local\\ProjectYuanTray_Wake_" + idHash;

                bool createdNew;
                using (var mutex = new Mutex(true, mutexName, out createdNew))
                {
                    if (!createdNew)
                    {
                        try
                        {
                            using (var wake = EventWaitHandle.OpenExisting(wakeEventName))
                            {
                                wake.Set();
                            }
                        }
                        catch
                        {
                            MessageBox.Show(
                                "YuanRelay 启动器已经在运行了（可检查任务栏右下角 YR 托盘图标）。\n\n目录：" + rootDir,
                                "YuanRelay",
                                MessageBoxButton.OK,
                                MessageBoxImage.Information
                            );
                        }
                        return;
                    }

                    using (var wakeEvent = new EventWaitHandle(false, EventResetMode.AutoReset, wakeEventName))
                    {
                        var app = new Application();
                        app.ShutdownMode = ShutdownMode.OnExplicitShutdown;
                        app.DispatcherUnhandledException += (s, e) =>
                        {
                            trace("DispatcherUnhandledException: " + e.Exception.ToString());
                            MessageBox.Show("界面未处理异常：" + e.Exception.Message, "YuanRelay", MessageBoxButton.OK, MessageBoxImage.Error);
                            e.Handled = true;
                        };

                        bool autoStartLaunch = false;
                        if (args != null)
                        {
                            for (int i = 0; i < args.Length; i++)
                            {
                                if (string.Equals(args[i], "--autostart", StringComparison.OrdinalIgnoreCase))
                                {
                                    autoStartLaunch = true;
                                    break;
                                }
                            }
                        }

                        var store = new LauncherStore(rootDir);
                        var win = new MainWindow(store, wakeEvent, autoStartLaunch);
                        app.MainWindow = win;
                        if (autoStartLaunch)
                        {
                            win.InitializeForBackgroundStart();
                            app.Run();
                        }
                        else
                        {
                            app.Run(win);
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                trace("FATAL: " + ex.ToString());
                MessageBox.Show("启动失败：" + ex.ToString(), "YuanRelay", MessageBoxButton.OK, MessageBoxImage.Error);
            }
        }

        private static void EnableDpiAwareness()
        {
            try
            {
                if (!SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2))
                {
                    SetProcessDPIAware();
                }
            }
            catch
            {
                try { SetProcessDPIAware(); } catch { }
            }
        }

        private static string ResolveProjectRoot()
        {
            string dir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\', '/');
            string cur = dir;
            for (int i = 0; i < 4; i++)
            {
                if (File.Exists(Path.Combine(cur, "src", "index.js"))) return cur;
                DirectoryInfo parent = Directory.GetParent(cur);
                if (parent == null) break;
                cur = parent.FullName;
            }
            return dir;
        }

        private static string BuildDirectoryHash(string rootDir)
        {
            using (var sha = SHA256.Create())
            {
                byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(rootDir.ToLowerInvariant()));
                var sb = new StringBuilder(24);
                for (int i = 0; i < 12; i++) sb.Append(hash[i].ToString("x2"));
                return sb.ToString();
            }
        }
    }
}
