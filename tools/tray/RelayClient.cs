using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;

namespace ProjectYuanTray
{
    internal sealed class ChannelHealth
    {
        public bool Enabled { get; set; }
        public bool Connected { get; set; }
        public int RetryCount { get; set; }
        public string LastError { get; set; }
    }

    internal sealed class HealthInfo
    {
        public bool Reachable { get; set; }
        public int HttpStatus { get; set; }
        public bool Ok { get; set; }
        public int Pid { get; set; }
        public int UptimeSec { get; set; }
        public bool OneBotEnabled { get; set; }
        public bool OneBotConnected { get; set; }
        public string OneBotUrl { get; set; }
        public int OneBotRetryCount { get; set; }
        public ChannelHealth OneBot { get; set; }
        public ChannelHealth Feishu { get; set; }
        public ChannelHealth Discord { get; set; }
        public ChannelHealth Telegram { get; set; }
        public int RunningCount { get; set; }
        public bool DesktopEnabled { get; set; }
        public bool DesktopConnected { get; set; }
        public bool DispatchEnabled { get; set; }
        public string DispatchHarness { get; set; }
        public string Error { get; set; }
    }

    internal sealed class WsTestResult
    {
        public bool PortOpen { get; set; }
        public bool HandshakeOk { get; set; }
        public bool AuthRejected { get; set; }
        public int HttpStatus { get; set; }
        public string Message { get; set; }
    }

    internal static class RelayClient
    {
        public static bool ParseWsEndpoint(string wsUrl, out string host, out int port, out string pathAndQuery, out string error)
        {
            host = "127.0.0.1";
            port = 3001;
            pathAndQuery = "/";
            error = null;

            if (string.IsNullOrWhiteSpace(wsUrl))
            {
                error = "WebSocket 地址为空";
                return false;
            }
            Uri uri;
            if (!Uri.TryCreate(wsUrl.Trim(), UriKind.Absolute, out uri))
            {
                error = "WebSocket 地址格式无效（示例：ws://127.0.0.1:3001）";
                return false;
            }
            string scheme = uri.Scheme.ToLowerInvariant();
            if (scheme != "ws" && scheme != "wss")
            {
                error = "协议必须是 ws:// 或 wss://";
                return false;
            }
            host = uri.Host;
            port = uri.IsDefaultPort ? (scheme == "wss" ? 443 : 80) : uri.Port;
            pathAndQuery = string.IsNullOrEmpty(uri.PathAndQuery) ? "/" : uri.PathAndQuery;
            return true;
        }

        public static Task<bool> ProbeTcpPortAsync(string host, int port, int timeoutMs)
        {
            return Task.Run(() =>
            {
                try
                {
                    using (var client = new TcpClient())
                    {
                        IAsyncResult ar = client.BeginConnect(host, port, null, null);
                        if (!ar.AsyncWaitHandle.WaitOne(timeoutMs))
                        {
                            return false;
                        }
                        client.EndConnect(ar);
                        return client.Connected;
                    }
                }
                catch
                {
                    return false;
                }
            });
        }

        public static Task<WsTestResult> TestOneBotWebSocketAsync(string wsUrl, string accessToken, int timeoutMs)
        {
            return Task.Run(() =>
            {
                var result = new WsTestResult();
                string host, pathAndQuery, parseErr;
                int port;
                if (!ParseWsEndpoint(wsUrl, out host, out port, out pathAndQuery, out parseErr))
                {
                    result.Message = parseErr;
                    return result;
                }

                if (wsUrl.Trim().StartsWith("wss://", StringComparison.OrdinalIgnoreCase))
                {
                    bool open = ProbeTcpPortAsync(host, port, timeoutMs).Result;
                    result.PortOpen = open;
                    result.HandshakeOk = open;
                    result.Message = open ? "TCP 端口已监听（wss 跳过明文握手检测）" : "端口未监听";
                    return result;
                }

                try
                {
                    using (var client = new TcpClient())
                    {
                        IAsyncResult ar = client.BeginConnect(host, port, null, null);
                        if (!ar.AsyncWaitHandle.WaitOne(timeoutMs))
                        {
                            result.Message = string.Format("连接 {0}:{1} 超时（端口未监听或被防火墙拦截）", host, port);
                            return result;
                        }
                        client.EndConnect(ar);
                        result.PortOpen = true;

                        client.ReceiveTimeout = timeoutMs;
                        client.SendTimeout = timeoutMs;

                        string pq = pathAndQuery;
                        if (!string.IsNullOrEmpty(accessToken))
                        {
                            pq += (pq.Contains("?") ? "&" : "?") + "access_token=" + Uri.EscapeDataString(accessToken);
                        }

                        byte[] keyBytes = new byte[16];
                        using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(keyBytes);
                        string wsKey = Convert.ToBase64String(keyBytes);

                        var req = new StringBuilder();
                        req.AppendFormat("GET {0} HTTP/1.1\r\n", pq);
                        req.AppendFormat("Host: {0}:{1}\r\n", host, port);
                        req.Append("Upgrade: websocket\r\n");
                        req.Append("Connection: Upgrade\r\n");
                        req.AppendFormat("Sec-WebSocket-Key: {0}\r\n", wsKey);
                        req.Append("Sec-WebSocket-Version: 13\r\n");
                        if (!string.IsNullOrEmpty(accessToken))
                        {
                            req.AppendFormat("Authorization: Bearer {0}\r\n", accessToken);
                        }
                        req.Append("\r\n");

                        NetworkStream ns = client.GetStream();
                        byte[] reqBytes = Encoding.ASCII.GetBytes(req.ToString());
                        ns.Write(reqBytes, 0, reqBytes.Length);
                        ns.Flush();

                        byte[] buf = new byte[2048];
                        int n = ns.Read(buf, 0, buf.Length);
                        if (n <= 0)
                        {
                            result.Message = "端口已开但服务器直接断开（可能是 Token 不匹配或非 WebSocket 服务）";
                            return result;
                        }
                        string resp = Encoding.ASCII.GetString(buf, 0, n);
                        int lineEnd = resp.IndexOf("\r\n", StringComparison.Ordinal);
                        string statusLine = lineEnd > 0 ? resp.Substring(0, lineEnd) : resp;
                        string[] parts = statusLine.Split(' ');
                        int code = 0;
                        if (parts.Length >= 2) int.TryParse(parts[1], out code);
                        result.HttpStatus = code;

                        if (code == 101)
                        {
                            result.HandshakeOk = true;
                            result.Message = string.Format("WebSocket 握手成功（{0}:{1}，HTTP 101）", host, port);
                        }
                        else if (code == 401 || code == 403)
                        {
                            result.AuthRejected = true;
                            result.Message = string.Format("端口已监听，但 Access Token 被拒绝（HTTP {0}）", code);
                        }
                        else
                        {
                            result.Message = string.Format("端口已监听，但返回非 WebSocket 响应（{0}）", statusLine);
                        }
                    }
                }
                catch (SocketException ex)
                {
                    result.Message = string.Format("{0}:{1} 未监听（{2}）", host, port, ex.SocketErrorCode);
                }
                catch (Exception ex)
                {
                    result.Message = "连接测试失败：" + ex.Message;
                }
                return result;
            });
        }

        public static Task<HealthInfo> GetHealthAsync(int port, string token)
        {
            return Task.Run(() =>
            {
                var info = new HealthInfo();
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create(string.Format("http://127.0.0.1:{0}/health", port));
                    req.Method = "GET";
                    req.Proxy = null;
                    req.Timeout = 2000;
                    req.ReadWriteTimeout = 2000;
                    if (!string.IsNullOrEmpty(token)) req.Headers["x-control-token"] = token;

                    using (var resp = (HttpWebResponse)req.GetResponse())
                    using (var sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                    {
                        info.Reachable = true;
                        info.HttpStatus = (int)resp.StatusCode;
                        string body = sr.ReadToEnd();
                        var dict = JsonUtil.ParseDict(body);
                        if (dict != null)
                        {
                            info.Ok = JsonUtil.GetBool(dict, "ok", false);
                            info.Pid = JsonUtil.GetInt(dict, "pid", 0);
                            info.UptimeSec = JsonUtil.GetInt(dict, "uptimeSec", 0);
                            info.RunningCount = JsonUtil.GetInt(dict, "runningCount", 0);
                            info.DesktopEnabled = JsonUtil.GetBool(dict, "desktopEnabled", false);
                            info.DesktopConnected = JsonUtil.GetBool(dict, "desktopConnected", false);
                            info.DispatchEnabled = JsonUtil.GetBool(dict, "dispatchEnabled", true);
                            info.DispatchHarness = JsonUtil.GetString(dict, "dispatchHarness", "cc");
                            var ob = JsonUtil.GetDict(dict, "onebot");
                            if (ob != null)
                            {
                                info.OneBotEnabled = JsonUtil.GetBool(ob, "enabled", false);
                                info.OneBotConnected = JsonUtil.GetBool(ob, "connected", false);
                                info.OneBotUrl = JsonUtil.GetString(ob, "url", "");
                                info.OneBotRetryCount = JsonUtil.GetInt(ob, "retryCount", 0);
                            }
                            var chs = JsonUtil.GetDict(dict, "channels");
                            if (chs != null)
                            {
                                info.OneBot = ParseChannelHealth(JsonUtil.GetDict(chs, "onebot"));
                                info.Feishu = ParseChannelHealth(JsonUtil.GetDict(chs, "feishu"));
                                info.Discord = ParseChannelHealth(JsonUtil.GetDict(chs, "discord"));
                                info.Telegram = ParseChannelHealth(JsonUtil.GetDict(chs, "telegram"));
                            }
                        }
                    }
                }
                catch (WebException wex)
                {
                    var resp = wex.Response as HttpWebResponse;
                    if (resp != null)
                    {
                        info.Reachable = true;
                        info.HttpStatus = (int)resp.StatusCode;
                        info.Error = "HTTP " + info.HttpStatus;
                        resp.Close();
                    }
                    else
                    {
                        info.Error = wex.Message;
                    }
                }
                catch (Exception ex)
                {
                    info.Error = ex.Message;
                }
                return info;
            });
        }

        private static ChannelHealth ParseChannelHealth(Dictionary<string, object> d)
        {
            if (d == null) return null;
            return new ChannelHealth
            {
                Enabled = JsonUtil.GetBool(d, "enabled", false),
                Connected = JsonUtil.GetBool(d, "connected", false),
                RetryCount = JsonUtil.GetInt(d, "retryCount", 0),
                LastError = JsonUtil.GetString(d, "lastError", "")
            };
        }

        public static Task<bool> RequestShutdownAsync(int port, string token)
        {
            return Task.Run(() =>
            {
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create(string.Format("http://127.0.0.1:{0}/shutdown", port));
                    req.Method = "POST";
                    req.Proxy = null;
                    req.Timeout = 3000;
                    req.ReadWriteTimeout = 3000;
                    req.ContentLength = 0;
                    if (!string.IsNullOrEmpty(token)) req.Headers["x-control-token"] = token;

                    using (var resp = (HttpWebResponse)req.GetResponse())
                    {
                        return (int)resp.StatusCode == 200;
                    }
                }
                catch
                {
                    return false;
                }
            });
        }
    }
}
