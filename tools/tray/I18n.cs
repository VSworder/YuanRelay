using System;

namespace ProjectYuanTray
{
    internal static class I18n
    {
        public static bool IsEn { get; set; }

        public static string LangCode
        {
            get { return IsEn ? "en" : "zh"; }
        }

        public static void SetLanguage(string code)
        {
            IsEn = string.Equals(code, "en", StringComparison.OrdinalIgnoreCase);
        }

        public static string T(string zh, string en)
        {
            return IsEn ? en : zh;
        }
    }
}
