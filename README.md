<p align="center">
  <img src="assets/logo.svg" alt="YuanRelay Logo" width="112" height="112" />
</p>

<h1 align="center">YuanRelay</h1>

<p align="center">
  <b>中文</b> | <a href="README_EN.md">English</a>
</p>

<p align="center">
  <strong>Windows 零依赖多通道本地 AI CLI 远程接线台</strong><br/>
  把手机上的 <b>飞书 / Discord / QQ（OneBot）/ Telegram（Beta）</b> 消息，零公网 IP、零第三方依赖地路由到本机 <b>5 大 AI CLI</b> 的任意已有会话。
</p>

> 零第三方 npm/NuGet 依赖：Relay 纯 Node.js 标准库实现（含手写飞书 Protobuf 长连接帧编解码），启动器由 Windows 内置 `.NET Framework 4.x` 编译，只随发行包附带 `node.exe` 与 `YuanRelay.exe`，不捆绑任何第三方 CLI 或协议端。

---

## 核心特性

- **四通道免公网 IP 共存（可任选单开或多开）**：
  - **飞书 / Lark**（通过官方 WebSocket 长连接接收消息）；
  - **Discord**（Gateway v10 长连接 + 代码块围栏感知分段）；
  - **QQ（OneBot v11）**（原生支持 NapCat 无黑窗静默托管、SnowLuma 与自定义 WS；若仅用飞书 / Discord / Telegram，完全无需装 QQ 或 NapCat）；
  - **Telegram（Beta）**（`getUpdates` 长轮询，30 秒建 Bot；已通过全套协议 Mock 回归，欢迎 Telegram 用户反馈真机体验）。
- **五家引擎统一路由**：同时管理 **Claude Code (`cc`)**、**DeepSeek Harness (`dsh` / ACP)**、**Antigravity CLI (`agy`)**、**Codex CLI (`codex`)**、**OpenCode (`opencode` / `oc`)**，五家均已真机验证，出门在外可直接续接电脑上已有的工作会话。
- **双模式可选**：
  - **自然语言前台总台模式**（默认开启，可选 `cc` 或 `agy` 驱动）：自然语言拉表/搜会话、绑定/解绑、跨会话转述（自动带前情提要与精简操作轨迹 + 二次确认卡片）、按关键词翻旧账、截屏（整屏或指定窗口）、双向收发文件与生图回传、本子记忆与定时提醒。
  - **纯 `/` 指令模式**（启动器一键关闭前台）：零额外模型开销，直接用确定性 `/` 指令高速切换会话（仍保留 DeepSeek 低余额提醒）。
- **WPF 单 EXE 托盘启动器（`YuanRelay.exe`）**：
  - 深灰机械 / 极简浅灰双主题、机械构成 `YR` 矢量图标与四色托盘状态灯；
  - 打开即做定点本地依赖自检（不自动乱起服务、不做全盘扫描）；
  - 统一多通道配置与 OneBot v11 WebSocket 托管（原生支持 NapCat 无黑窗静默托管、3 选 1 登录策略、3 选 1 WebUI 弹出与实时控制台日志）。
- **三层解耦的章程与人设**：
  - `dispatch/charter.md`：纯功能规范、19 个 MCP 工具规则、回执四字段铁律与安全红线（默认中性克制、无颜文字，随版本统一升级）；
  - `data/persona.md`（可选，用户手建）：自定义称呼、语气与风格偏好，不被版本升级覆盖（参考 [dispatch/persona.example.md](dispatch/persona.example.md)）；
  - `data/profile.md` + `data/memory.json`：只读个人背景资料 + 待办/偏好/在做记事本。

---

## 快速上手

1. 解压发行包到任意目录（支持中文路径）。
2. 确保本机已安装至少一个受支持的 CLI（[Claude Code](https://code.claude.com) / DSH / Antigravity `agy` / Codex CLI / OpenCode），并准备好任一消息通道（**飞书自建应用 / Discord Bot / QQ OneBot 协议端 / Telegram Bot**，四选一或多选）。
3. **推荐使用图形启动器**：双击 **`YuanRelay.exe`**
   - 在「依赖自检」与「协议端设置」配置你要启用的通道（QQ OneBot / 飞书 / Discord / Telegram）与白名单（首次不知自己 ID 可先留空白名单给 Bot 发一句话，从日志直接复制）；
   - 按需开启或关闭「启用自然语言前台总台」；
   - 自检通过后点击 **「一键启动」** 即可（也可直接在托盘控制与查看日志）。
4. **命令行方式（可选）**：运行 `setup.bat` 初始化配置后运行 `start.bat`。

---

## 余额查询与令牌使用

使用 `/余额`、`/balance` 或后台低余额提醒时，Relay 只在启用余额查询且同一份 Claude Code `settings.json` 明确配置了 DeepSeek 官方服务时才使用其中的令牌。`env.ANTHROPIC_BASE_URL` 应为 `https://api.deepseek.com/anthropic` 或 `https://api.deepseek.com`，`env.ANTHROPIC_AUTH_TOKEN` 应为对应的 DeepSeek 令牌。

Relay 仅向 `https://api.deepseek.com/user/balance` 查询余额，不跟随重定向。服务地址缺失、使用其他服务商或自定义余额接口时，Relay 跳过 DeepSeek 查询，已启用的 Antigravity 额度查询仍可使用。设置 `balance.enabled` 为 `false` 可关闭 DeepSeek 余额查询和提醒。

## v1.0.1 的语言与回执

在启动器标题栏点 `EN` 或 `中文`，下一条系统提示就会使用所选语言，无需重启 Relay。语言对本机所有通道生效。没有启动器配置时默认使用中文。切换语言会改变帮助、确认卡片和系统回执的显示，文件名、消息正文、引擎原始输出和第三方报错保留原文。

转述和发送工作区文件时，请先核对卡片上的目标、路径和操作。转述可回复「确认转述」，文件可回复「确认发送」。两种语言都接受 `confirm` 和 `cancel`。未处理的转述结果超过 30 分钟后不会再插入下一轮前台对话。开机自启时，启动器会在托盘等待，打开主界面时才显示窗口。

## v1.1.0 Antigravity 桌面原生续接与手机审批

- **可选桌面原生续接**：在启动器新增的桌面接入面板中按需启用 Antigravity 桌面 Sidecar 接入并显式授权目标工作区后，可在手机端直接续接正在运行的 Antigravity 桌面原会话；未启用时仍保留原有只读展示与 1 对 1 兄弟分支接力作为兜底。
- **手机端四位码审批**：当已授权的 Antigravity 桌面会话触发审批请求时，Relay 会向绑定通道推送审批卡片与一次性四位验证码，支持 `/审批` 查看待办，回复 `/y <四位码>`（或 `/批准`、`/approve`）批准，或 `/n <四位码> [原因]`（或 `/拒绝`、`/deny`、`/reject`）拒绝；支持自动切回原会话并恢复最小化窗口。
- **兼容性与安全边界**：
  - 手机审批依赖 Windows UI Automation 与当前 Antigravity 桌面控件结构，上游桌面版更新后可能出现兼容性变化；若检测或核验失败，Relay 严格执行**绝不代批**原则，需回到电脑桌面手动处理。
  - **暂不支持锁屏状态下审批**；短码存在有效期与错误次数限制，防重放且绑定原始发起人。

## 常用 `/` 指令

以下指令由 Relay 直接解析。

| 指令 | 说明 |
|---|---|
| `/h` | 查看五家引擎会话总数 |
| `/h cc` / `/h dsh` / `/h agy` / `/h codex` / `/h opencode` | 查看该引擎最近会话列表（加 `all` 看全部；别名 `/h oc`） |
| `/u 3` | 绑定第 3 条会话；之后直接发文字即直达该会话 |
| `/u 0` / `/home` | 解绑回到前台总台（纯指令模式下仅解绑；兼容旧别名 `/yxj`） |
| `/new [harness] [工作区]` | 在指定工作区新开会话 |
| `/fork` / `/stopbg` | CC 会话在电脑后台跑着时用副本继续或停掉后台 |
| `/s` / `/stop` | 查看状态（含运行操作进度与本机健康快照） / 停掉正在运行的一轮 |
| `/engine [cc\|agy\|on\|off]` | 手机端查看或热切前台引擎 / 纯指令模式（无需重启） |
| `/model [模型\|default]` / `/effort [low\|medium\|high\|default]` | 按当前绑定会话临时切换模型或推理强度（不改本机全局配置；别名 `/模型`、`/强度`） |
| `/handoff [clear\|unlink]`（`/交接`） | 导出/查看桌面双生同步状态，`clear` 手动清规则（桌面读完后也会自动清理），`unlink` 解除配对 |
| `/last` / `/last file` | 重发上一轮超长输出 / 以文件发送全文 |
| `/clean` / `/id` | 清空附件暂存区 / 查看完整会话 ID 与工作目录 |
| `/balance`（`/余额`） | 查看 DeepSeek 余额和已启用的 Antigravity 额度。需单独登录 `agy` CLI，额度缓存 5 分钟 |
| `/审批`、`/y <四位码>`、`/n <四位码> [原因]` | 查看或处理 Antigravity 桌面待审批请求（别名 `/批准`、`/approve`、`/拒绝`、`/deny`、`/reject`） |
| `/notebook`（`/本子`） / `/reset`（`/换页`） | 查看前台记忆 / 给当前前台引擎换一页新会话（本子不丢） |

---

## 桌面端与 CLI 会话互通 & 分支接力

不同 AI 引擎的桌面端与 CLI 存储策略有所差异：

| 引擎 | 桌面端与 CLI 互通方式 | YuanRelay 推荐用法 |
|---|---|---|
| **Claude Code (`cc`)** | CLI、VS Code 插件与 **Claude Desktop Code（Local 模式）** 共用 `projects/*.jsonl`（自动兼容自定义 `CLAUDE_CONFIG_DIR` 与 `~/.claude` 双目录合并及桌面标题识别；Chat 模式在云端独立） | 直接 `/u` 续接；后台在跑或桌面端正打开时推荐 `/fork` 或分支接力 |
| **DeepSeek Harness (`dsh`)** | 共用 `~/.dsh/sessions/`，ACP 模式可直接续接并写回桌面分组 | 直接 `/u` 续接或 `/new dsh` 新建 |
| **Antigravity (`agy`)** | 桌面版（`~/.gemini/antigravity/`）与 CLI（`~/.gemini/antigravity-cli/`）官方分库隔离 | `/h agy` 只读列出桌面版会话（`[桌面版·只读]`），禁止直接写回防损坏；用**分支接力**无缝续接 |
| **Codex CLI (`codex`)** | CLI 与桌面端共用 `~/.codex/sessions/**/rollout-*.jsonl`（受 `CODEX_HOME` 控制） | 直接 `/h codex`、`/u` 续接或 `/new codex` 新建；默认采用保守 `workspace-write` 沙箱，支持文件收发与分支接力 |
| **OpenCode (`opencode`)** | CLI 与桌面端共用无锁只读 `opencode.db`（受 `XDG_DATA_HOME` 控制） | 直接 `/h opencode`（别名 `/h oc`）、`/u` 续接或 `/new opencode` 新建；支持内置免费模型与自定义 provider |

> **Telegram（Beta）** 默认关闭。长轮询、群聊命令、分段和文件收发采用本地模拟测试，尚未做真机验证。欢迎通过 Issue 反馈，附上操作步骤和脱敏后的报错即可，请勿附带令牌或个人聊天内容。

### Antigravity 桌面版 1 对 1 同向持久兄弟 & 双向增量同步
1. **首次出门建兄弟**：在聊天里发 `/h agy` 找到标有 `[桌面版·只读]` 的桌面版会话，对前台说「把这条桌面版会话接力开一条新 `agy`（或 `cc`）会话继续干活」。后端自动通过零锁只读 SQLite 获取官方精准工作区并登记 1 对 1 同向持久兄弟（`data/handoffs/index.json`）。
2. **原装摘要优先 + 无盲区打包**：清洗后 ≤ 12,000 字**全量无损直灌**；超长会话优先从 `CHECKPOINT` / `transcript_full.jsonl` 无截断复用官方原装 `/compact` 摘要（0 模型调用、0 中段盲区），无官方摘要时采用分段滚动压缩 + 最近 4 轮原文保真，同时写出完整归档至 `data/handoffs/<shortId>-full.md`。
3. **外出 → 回家零命令感知（阅后自动清理）**：兄弟会话每轮完成都会静默刷新 `<精准工作区>/.agents/rules/projectyuan-remote-handoff.md`（带 `trigger: always_on` 与防自回环声明，严格 ≤ 12 KB）并幂等加入 `.git/info/exclude`（**不改 `.gitignore`，`git status` 零脏改动**），桌面版原会话无需重开即可直接热加载；待桌面原会话完成新一轮读取后，YuanRelay 会自动清理该规则文件与 exclude 残留，避免后续轮次重复占用上下文。
4. **在家 → 再出门增量同步**：回家在桌面端继续工作后再出门，直接续接或重新绑定同一条老兄弟即可——YuanRelay 自动按防漂移水位线只抓取桌面端新增对话前置注入（≤ 8,000 字原样直灌，无新增则 0 字节开销，执行失败绝不推进水位线），不再每次出门堆积碎片会话；跨工作区显式派生则作为独立一次性分支，绝不覆盖同向配对。
5. **随时导出、清理与解绑**：发 `/handoff`（`/交接`）查看配对与手动导出；`/handoff clear`（`/交接 清除`）一键清净规则文件、变空的 `.agents` 目录与 `.git/info/exclude` 条目；`/handoff unlink` 仅解除兄弟配对（不删任何会话）。

---

## 自定义前台人设与风格

发行版默认使用清爽、中性、克制的通用章程 [dispatch/charter.md](dispatch/charter.md)。

如果你想给前台定制称呼、语气或说话习惯：
1. 在启动器总览页直接点击 **「编辑人设 (persona.md)」**（首次自动从 [dispatch/persona.example.md](dispatch/persona.example.md) 复制模板）或 **「编辑档案 (profile.md)」**；也可手动将模板复制为 `data/persona.md`；
2. 按你的偏好编辑并保存，下一轮对话自动生效（无需重启）；
3. `data/` 目录位于 `.gitignore` 且被系统列为只读/敏感文件，**升级 YuanRelay 不会覆盖你的自定义人设，模型也无法改写或外发它**。

---

## 安全默认与风险提示

- **单人私聊白名单**：仅各通道 `allowUsers` 中的用户 ID 可触发；`agy` 前台与业务会话强制拦截所有四通道群聊。
- **最小权限边界**：
  - 前台仅允许只读/联网与 `relay_*` MCP 工具，禁用一切通用写盘工具；
  - `cc` 前台默认通过 `--system-prompt` + `--setting-sources local` 隔离全局编码提示词与用户级 `CLAUDE.md`，不改动你的全局 `settings.json`；
  - `agy` 前台通过工作区外临时 `--settings` 仅放行 `relay` MCP，不修改全局配置、不开启 `--dangerously-skip-permissions`；
  - 跨会话转述与发送白名单工作区现成文件均须用户回复确认卡片后执行；敏感配置/密钥、`persona.md`、`profile.md`、`charter.md` 均硬拦截（403）。
- **使用风险**：
  - OneBot 协议端（NapCat / SnowLuma 等）属于第三方 QQ 接入方案，**存在封号风险**，建议使用小号或优先使用飞书 / Discord 官方 Bot；
  - 请勿在 `data/memory.json`、`data/profile.md` 或 `data/persona.md` 中存放密码、密钥或 Token。

---

## 演进路线（Roadmap）

- **v1.1.0** 支持五种工作引擎、四个消息通道、中英文运行时回执，以及可选的 Antigravity 桌面原生续接与手机端四位码审批。Telegram 保留 Beta。
- **后续方向** 进入以稳定维护为主的阶段，优先解决实际使用中的兼容与可靠性问题；原生 API 前台、分级权限和本地条件告警等方向暂缓，当前版本尚未提供。

---

## 许可

- **v1.1.0 起**，本仓库代码与 `dispatch/charter.md` 采用 **FSL-1.1-MIT**（见 [LICENSE](LICENSE)）：允许内部与商业开发自用，禁止竞品换皮商业分发，每个版本自发布之日起满两年自动转为 MIT。
- **历史版本（`v1.0.0`–`v1.0.1`）** 永久保留其发布时的 **MIT** 许可。
- 随发行包附带的 `node.exe`：Node.js MIT 及捆绑组件许可（见 [third-party/node-LICENSE](third-party/node-LICENSE)）。
- 如需自行重编启动器：运行 `powershell -ExecutionPolicy Bypass -File tools\tray\build.ps1`（需 Windows 自带 `.NET Framework 4.x`，零额外 SDK）。
