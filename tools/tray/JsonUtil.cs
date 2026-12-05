using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;

namespace ProjectYuanTray
{
    internal static class JsonUtil
    {
        private static JavaScriptSerializer CreateSerializer()
        {
            var js = new JavaScriptSerializer();
            js.MaxJsonLength = 16 * 1024 * 1024;
            return js;
        }

        public static Dictionary<string, object> ReadDict(string path)
        {
            if (!File.Exists(path)) return null;
            string raw = File.ReadAllText(path, Encoding.UTF8);
            if (string.IsNullOrWhiteSpace(raw)) return new Dictionary<string, object>();
            object obj = CreateSerializer().DeserializeObject(raw);
            var dict = obj as Dictionary<string, object>;
            if (dict == null) throw new InvalidDataException("JSON root is not an object.");
            return dict;
        }

        public static Dictionary<string, object> ParseDict(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return null;
            object obj = CreateSerializer().DeserializeObject(raw);
            return obj as Dictionary<string, object>;
        }

        public static void WriteAtomic(string path, object obj, bool keepBackup)
        {
            string dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir))
            {
                Directory.CreateDirectory(dir);
            }
            string compact = CreateSerializer().Serialize(obj);
            string pretty = PrettyPrint(compact);
            string tmp = path + ".tmp." + Guid.NewGuid().ToString("N");
            File.WriteAllText(tmp, pretty, new UTF8Encoding(false));
            try
            {
                if (keepBackup && File.Exists(path))
                {
                    File.Copy(path, path + ".bak", true);
                }
                if (File.Exists(path))
                {
                    File.Delete(path);
                }
                File.Move(tmp, path);
            }
            catch
            {
                try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
                throw;
            }
        }

        public static Dictionary<string, object> GetDict(Dictionary<string, object> root, string key)
        {
            if (root == null || !root.ContainsKey(key)) return null;
            return root[key] as Dictionary<string, object>;
        }

        public static Dictionary<string, object> EnsureDict(Dictionary<string, object> root, string key)
        {
            Dictionary<string, object> d = GetDict(root, key);
            if (d == null)
            {
                d = new Dictionary<string, object>();
                root[key] = d;
            }
            return d;
        }

        public static string GetString(Dictionary<string, object> dict, string key, string fallback)
        {
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null) return fallback;
            return Convert.ToString(dict[key]);
        }

        public static bool GetBool(Dictionary<string, object> dict, string key, bool fallback)
        {
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null) return fallback;
            try { return Convert.ToBoolean(dict[key]); }
            catch { return fallback; }
        }

        public static int GetInt(Dictionary<string, object> dict, string key, int fallback)
        {
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null) return fallback;
            try { return Convert.ToInt32(dict[key]); }
            catch { return fallback; }
        }

        public static List<string> GetStringList(Dictionary<string, object> dict, string key)
        {
            var list = new List<string>();
            if (dict == null || !dict.ContainsKey(key) || dict[key] == null) return list;
            var enumerable = dict[key] as IEnumerable;
            if (enumerable == null || dict[key] is string) return list;
            foreach (object item in enumerable)
            {
                if (item != null)
                {
                    string s = Convert.ToString(item);
                    if (!string.IsNullOrWhiteSpace(s)) list.Add(s);
                }
            }
            return list;
        }

        public static string PrettyPrint(string json)
        {
            if (string.IsNullOrEmpty(json)) return "{}";
            var sb = new StringBuilder(json.Length * 2);
            int indent = 0;
            bool inString = false;
            bool escaped = false;

            for (int i = 0; i < json.Length; i++)
            {
                char ch = json[i];
                if (inString)
                {
                    sb.Append(ch);
                    if (escaped) escaped = false;
                    else if (ch == '\\') escaped = true;
                    else if (ch == '"') inString = false;
                    continue;
                }

                if (ch == '"')
                {
                    inString = true;
                    sb.Append(ch);
                }
                else if (ch == '{' || ch == '[')
                {
                    sb.Append(ch);
                    // Keep empty {} or [] on one line
                    int next = i + 1;
                    while (next < json.Length && char.IsWhiteSpace(json[next])) next++;
                    if (next < json.Length && ((ch == '{' && json[next] == '}') || (ch == '[' && json[next] == ']')))
                    {
                        sb.Append(json[next]);
                        i = next;
                    }
                    else
                    {
                        indent++;
                        sb.AppendLine();
                        AppendIndent(sb, indent);
                    }
                }
                else if (ch == '}' || ch == ']')
                {
                    indent = Math.Max(0, indent - 1);
                    sb.AppendLine();
                    AppendIndent(sb, indent);
                    sb.Append(ch);
                }
                else if (ch == ',')
                {
                    sb.Append(ch);
                    sb.AppendLine();
                    AppendIndent(sb, indent);
                }
                else if (ch == ':')
                {
                    sb.Append(": ");
                }
                else if (!char.IsWhiteSpace(ch))
                {
                    sb.Append(ch);
                }
            }
            sb.AppendLine();
            return sb.ToString();
        }

        private static void AppendIndent(StringBuilder sb, int level)
        {
            for (int i = 0; i < level; i++) sb.Append("  ");
        }
    }
}
