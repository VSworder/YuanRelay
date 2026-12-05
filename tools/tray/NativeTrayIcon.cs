using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Forms;

namespace ProjectYuanTray
{
    /// <summary>
    /// Native Win32 Shell_NotifyIconW tray icon using NOTIFYICON_VERSION_4 + deterministic per-path NIF_GUID.
    /// Avoids .NET Framework 4.x WinForms NotifyIcon quirks on Windows 11 24H2/25H2.
    /// </summary>
    internal sealed class NativeTrayIcon : IDisposable
    {
        public const int WM_TRAYICON = 0x8000 + 101; // WM_APP + 101

        private const uint NIM_ADD = 0x00000000;
        private const uint NIM_MODIFY = 0x00000001;
        private const uint NIM_DELETE = 0x00000002;
        private const uint NIM_SETVERSION = 0x00000004;

        private const uint NIF_MESSAGE = 0x00000001;
        private const uint NIF_ICON = 0x00000002;
        private const uint NIF_TIP = 0x00000004;
        private const uint NIF_INFO = 0x00000010;
        private const uint NIF_GUID = 0x00000020;
        private const uint NIF_SHOWTIP = 0x00000080;

        private const uint NOTIFYICON_VERSION_4 = 4;

        private const int WM_LBUTTONDBLCLK = 0x0203;
        private const int WM_RBUTTONUP = 0x0205;
        private const int WM_CONTEXTMENU = 0x007B;

        private const uint NIIF_NONE = 0x00000000;
        private const uint NIIF_INFO = 0x00000001;
        private const uint NIIF_WARNING = 0x00000002;
        private const uint NIIF_ERROR = 0x00000003;

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct NOTIFYICONDATA
        {
            public uint cbSize;
            public IntPtr hWnd;
            public uint uID;
            public uint uFlags;
            public uint uCallbackMessage;
            public IntPtr hIcon;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)]
            public string szTip;
            public uint dwState;
            public uint dwStateMask;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)]
            public string szInfo;
            public uint uTimeoutOrVersion;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)]
            public string szInfoTitle;
            public uint dwInfoFlags;
            public Guid guidItem;
            public IntPtr hBalloonIcon;
        }

        [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool Shell_NotifyIconW(uint dwMessage, ref NOTIFYICONDATA lpData);

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hWnd);

        private readonly IntPtr _hwnd;
        private readonly Guid _guid;
        private readonly uint _uid = 101;
        private bool _added;
        private bool _usingGuid;
        private IntPtr _hIcon = IntPtr.Zero;
        private string _tip = "YuanRelay";
        private ContextMenuStrip _menu;

        public bool IsAdded { get { return _added; } }
        public string LastStatus { get; private set; }
        public int LastWin32Error { get; private set; }

        public event Action DoubleClicked;

        public NativeTrayIcon(IntPtr ownerHwnd, string exePath, ContextMenuStrip menu)
        {
            _hwnd = ownerHwnd;
            _guid = DeriveGuid(exePath ?? "YuanRelay");
            _menu = menu;
            LastStatus = "未注册";
        }

        public void SetContextMenu(ContextMenuStrip menu)
        {
            _menu = menu;
        }

        public bool AddOrUpdate(Icon icon, string tooltip)
        {
            if (_hwnd == IntPtr.Zero)
            {
                LastStatus = "ownerHwnd=0";
                return false;
            }
            if (icon != null)
            {
                _hIcon = icon.Handle;
            }
            if (tooltip != null)
            {
                _tip = tooltip.Length > 127 ? tooltip.Substring(0, 127) : tooltip;
            }

            if (_added)
            {
                NOTIFYICONDATA mod = CreateBaseData(_usingGuid);
                mod.uFlags = NIF_ICON | NIF_TIP | NIF_SHOWTIP | (_usingGuid ? NIF_GUID : 0u);
                mod.hIcon = _hIcon;
                mod.szTip = _tip;
                bool ok = Shell_NotifyIconW(NIM_MODIFY, ref mod);
                if (ok)
                {
                    LastWin32Error = 0;
                    LastStatus = _usingGuid ? "原生已注册 (GUID+v4)" : "原生已注册 (uID+v4)";
                    return true;
                }
                // Explorer may have restarted or dropped the icon; try re-adding cleanly.
                _added = false;
            }

            return RegisterInternal();
        }

        public bool ForceReadd()
        {
            Remove();
            return RegisterInternal();
        }

        private bool RegisterInternal()
        {
            // Attempt 1: Modern Win11 NIF_GUID + NOTIFYICON_VERSION_4
            // Clean any stale registration for this GUID first.
            NOTIFYICONDATA del = CreateBaseData(true);
            del.uFlags = NIF_GUID;
            Shell_NotifyIconW(NIM_DELETE, ref del);

            NOTIFYICONDATA addGuid = CreateBaseData(true);
            addGuid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_GUID | NIF_SHOWTIP;
            addGuid.uCallbackMessage = WM_TRAYICON;
            addGuid.hIcon = _hIcon;
            addGuid.szTip = _tip;

            if (Shell_NotifyIconW(NIM_ADD, ref addGuid))
            {
                _added = true;
                _usingGuid = true;
                SetVersion(true);
                LastWin32Error = 0;
                LastStatus = "原生已注册 (GUID+v4)";
                return true;
            }
            int err1 = Marshal.GetLastWin32Error();

            // Attempt 2: Classic uID mode (no NIF_GUID)
            NOTIFYICONDATA delClassic = CreateBaseData(false);
            Shell_NotifyIconW(NIM_DELETE, ref delClassic);

            NOTIFYICONDATA addClassic = CreateBaseData(false);
            addClassic.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_SHOWTIP;
            addClassic.uCallbackMessage = WM_TRAYICON;
            addClassic.hIcon = _hIcon;
            addClassic.szTip = _tip;

            if (Shell_NotifyIconW(NIM_ADD, ref addClassic))
            {
                _added = true;
                _usingGuid = false;
                SetVersion(false);
                LastWin32Error = 0;
                LastStatus = "原生已注册 (uID+v4)";
                return true;
            }
            int err2 = Marshal.GetLastWin32Error();

            _added = false;
            LastWin32Error = err2 != 0 ? err2 : err1;
            LastStatus = string.Format("NIM_ADD失败 (guidErr=0x{0:X}, uidErr=0x{1:X})", err1, err2);
            return false;
        }

        private void SetVersion(bool useGuid)
        {
            NOTIFYICONDATA ver = CreateBaseData(useGuid);
            ver.uFlags = useGuid ? NIF_GUID : 0u;
            ver.uTimeoutOrVersion = NOTIFYICON_VERSION_4;
            Shell_NotifyIconW(NIM_SETVERSION, ref ver);
        }

        public void ShowBalloon(string title, string text, ToolTipIcon iconType)
        {
            if (!_added || _hwnd == IntPtr.Zero) return;
            NOTIFYICONDATA data = CreateBaseData(_usingGuid);
            data.uFlags = NIF_INFO | NIF_SHOWTIP | (_usingGuid ? NIF_GUID : 0u);
            data.szInfoTitle = Truncate(title ?? "YuanRelay", 63);
            data.szInfo = Truncate(text ?? "", 255);
            switch (iconType)
            {
                case ToolTipIcon.Warning: data.dwInfoFlags = NIIF_WARNING; break;
                case ToolTipIcon.Error: data.dwInfoFlags = NIIF_ERROR; break;
                case ToolTipIcon.Info: data.dwInfoFlags = NIIF_INFO; break;
                default: data.dwInfoFlags = NIIF_NONE; break;
            }
            Shell_NotifyIconW(NIM_MODIFY, ref data);
        }

        public void HandleMessage(Message m)
        {
            HandleWndProc(m.Msg, m.LParam);
        }

        public void HandleWndProc(int msg, IntPtr lParam)
        {
            if (msg != WM_TRAYICON) return;
            int ev = (int)(lParam.ToInt64() & 0xFFFF);

            if (ev == WM_LBUTTONDBLCLK)
            {
                if (DoubleClicked != null) DoubleClicked();
            }
            else if (ev == WM_RBUTTONUP || ev == WM_CONTEXTMENU)
            {
                if (_menu != null)
                {
                    SetForegroundWindow(_hwnd);
                    _menu.Show(Cursor.Position);
                }
            }
        }

        public void Remove()
        {
            if (_hwnd == IntPtr.Zero) return;
            if (_added)
            {
                NOTIFYICONDATA del = CreateBaseData(_usingGuid);
                del.uFlags = _usingGuid ? NIF_GUID : 0u;
                Shell_NotifyIconW(NIM_DELETE, ref del);
                _added = false;
            }
        }

        private NOTIFYICONDATA CreateBaseData(bool useGuid)
        {
            var d = new NOTIFYICONDATA();
            d.cbSize = (uint)Marshal.SizeOf(typeof(NOTIFYICONDATA));
            d.hWnd = _hwnd;
            d.uID = _uid;
            d.guidItem = useGuid ? _guid : Guid.Empty;
            d.szTip = "";
            d.szInfo = "";
            d.szInfoTitle = "";
            return d;
        }

        private static Guid DeriveGuid(string input)
        {
            using (var sha = SHA256.Create())
            {
                byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes("ProjectYuanTray::" + input.ToLowerInvariant()));
                byte[] g = new byte[16];
                Array.Copy(hash, 0, g, 0, 16);
                return new Guid(g);
            }
        }

        private static string Truncate(string s, int max)
        {
            if (string.IsNullOrEmpty(s)) return "";
            return s.Length > max ? s.Substring(0, max) : s;
        }

        public void Dispose()
        {
            Remove();
        }
    }
}
