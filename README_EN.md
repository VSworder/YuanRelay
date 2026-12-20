<p align="center">
  <img src="assets/logo.svg" alt="YuanRelay Logo" width="112" height="112" />
</p>

<h1 align="center">YuanRelay</h1>

<p align="center">
  <a href="README.md">中文</a> | <b>English</b>
</p>

<p align="center">
  <strong>Zero-Dependency Windows Multi-Channel Local AI CLI Remote Relay</strong><br/>
  Route mobile messages from <b>Feishu / Lark, Discord, QQ (OneBot v11), and Telegram (Beta)</b> to any existing local session across <b>5 AI CLIs</b> — with zero public IP and zero third-party dependencies.
</p>

> Zero third-party npm/NuGet dependencies: Relay runs on pure Node.js stdlib (including a hand-written Feishu Protobuf WebSocket frame codec), and the launcher is compiled with Windows built-in `.NET Framework 4.x`. The release archive ships only `node.exe` and `YuanRelay.exe`, bundling no third-party CLIs or QQ protocol apps.

---

## Key Features

- **4 Channels Simultaneously, Zero Public IP**:
  - **Feishu / Lark**: Connect directly over the official WebSocket interface.
  - **Discord**: Gateway v10 WebSocket + code-fence-aware chunking.
  - **QQ (OneBot v11)**: Built-in silent NapCat management, SnowLuma, and custom OneBot WS (optional — skip QQ/NapCat completely if using Feishu, Discord, or Telegram).
  - **Telegram (Beta)**: Uses `getUpdates` long polling. Disabled by default.
- **5 Local AI CLI Engines Unified**:
  - **Claude Code (`cc`)** (including VS Code extension & Claude Desktop Code Local Mode),
  - **DeepSeek Harness (`dsh` / ACP)**,
  - **Antigravity CLI (`agy`)** (plus read-only Antigravity Desktop listing & bidirectional incremental sync),
  - **Codex CLI (`codex`)**,
  - **OpenCode (`opencode` / `oc`)**.
- **Two Modes**:
  - **Natural-Language Dispatcher** (enabled by default, powered by `cc` or `agy`): list/search sessions, bind/unbind, cross-session handoff with summary + confirmation card, transcript search, screen/window capture, bidirectional file/image transfer, shared notebook & reminders.
  - **Pure `/` Command Mode** (1-click toggle in launcher): zero extra model usage; instant deterministic `/` routing across all 5 engines.
- **Single-EXE WPF Tray Launcher (`YuanRelay.exe`)**:
  - Dark Slate / Light Slate dual theme, bilingual **中文 / English** live switcher, mechanical Constructivist `YR` vector icon & 4-state tray indicator;
  - Targeted local dependency self-check (no full-disk scan, no surprise auto-launch);
  - Optional Windows startup + auto-start services; dynamic local Claude Code model & effort selector; unified multi-channel & OneBot v11 config; live console without pop-up black windows.
- **Three-Layer Decoupled Charter & Persona**:
  - `dispatch/charter.md`: functional spec, 19 MCP tool rules, receipt format & safety guardrails (neutral tone, upgraded with releases);
  - `data/persona.md` (optional, user-created): custom tone/style never overwritten on upgrades (see [dispatch/persona.example.md](dispatch/persona.example.md));
  - `data/profile.md` + `data/memory.json`: read-only user background + shared notebook.

---

## Quick Start

1. Extract the release zip to any folder (non-ASCII paths supported).
2. Install at least one supported local AI CLI ([Claude Code](https://code.claude.com) / DSH / Antigravity `agy` / Codex CLI / OpenCode) and prepare at least one messaging channel (**Feishu / Discord / QQ OneBot / Telegram**).
3. **Recommended — Graphical Launcher**: Double-click **`YuanRelay.exe`**
   - Click `EN` in the title bar to switch to English anytime;
   - Configure your enabled channel(s) and allowlist in **Channels & WS** (leave allowlist blank on your first message to copy your user ID directly from logs);
   - Check engine paths in **Dependencies** and choose your dispatcher engine/model on **Overview**;
   - Click **Start All**.
4. **CLI alternative (optional)**: Run `setup.bat`, then `start.bat`.

---

## Balance checks and credentials

For `/balance` and automatic low-balance alerts, Relay uses a token only when balance checks are enabled and the same Claude Code `settings.json` file identifies DeepSeek as the provider. Set `env.ANTHROPIC_BASE_URL` to `https://api.deepseek.com/anthropic` or `https://api.deepseek.com` and use a matching DeepSeek token for `env.ANTHROPIC_AUTH_TOKEN`.

Relay sends balance requests only to `https://api.deepseek.com/user/balance` and rejects redirects. If the provider is missing, another service is configured or the balance endpoint is customized, Relay skips the DeepSeek check. Antigravity quota checks still work independently. Set `balance.enabled` to `false` to turn off DeepSeek balance checks and alerts.

## Language and confirmations in v1.0.1

Select `EN` or `中文` in the launcher title bar. The next system message uses that language across all channels on this PC. Relay defaults to Chinese if no launcher settings exist. The switch covers help, confirmation cards and system messages. It preserves filenames, user text, session output and raw errors from external tools.

Before confirming a transfer or file upload, check the destination, file path and requested action on the card. Reply `confirm` to proceed or `cancel` to stop. Both commands work in either language. Transfer receipts older than 30 minutes are no longer added to the next dispatcher chat. At Windows sign-in the launcher starts in the tray and waits until you open its window.

## Antigravity Desktop Continuation & Mobile Approval in v1.1.0

- **Opt-in Native Desktop Continuation**: Enable Antigravity Desktop Sidecar integration and grant specific workspaces in the launcher's Desktop panel to continue active Antigravity Desktop sessions directly from mobile. When disabled, read-only listing and 1-to-1 sibling branch handoff remain available as the explicit fallback.
- **Mobile 4-Digit Approval Cards**: When an authorized Antigravity Desktop session waits on a permission prompt, Relay pushes an approval card with a one-time 4-digit code. Use `/approve <code>` (`/y <code>`) or `/deny <code> [reason]` (`/n <code> [reason]`, `/reject`) to decide remotely, with automatic conversation switching and minimized-window restore.
- **Compatibility & Safety Boundaries**:
  - Mobile approval relies on Windows UI Automation and the current Antigravity Desktop control layout; upstream desktop updates may affect compatibility. Whenever identity or UI state cannot be verified safely, Relay **fails closed and never auto-approves** — handle it directly on the desktop instead.
  - **Lock-screen approval is not supported**. Codes expire automatically, enforce attempt limits, prevent replay, and are bound to the original authorized user.

## Common `/` Commands

Relay handles these commands directly.

| Command | Description |
|---|---|
| `/h` | Show session counts across all 5 engines |
| `/h cc` / `/h dsh` / `/h agy` / `/h codex` / `/h opencode` | List recent sessions for an engine (add `all` for full list; alias `/h oc`) |
| `/u 3` | Bind session #3; subsequent messages route directly to it |
| `/u 0` / `/home` | Unbind back to dispatcher (or idle in pure command mode; alias `/yxj`) |
| `/new [harness] [workspace]` | Start a new session in the specified workspace |
| `/fork` / `/stopbg` | Fork a busy background Claude Code session or stop its background run |
| `/s` / `/stop` | Show status (progress & host health) / stop the active turn |
| `/engine [cc\|agy\|on\|off]` | Inspect or hot-switch dispatcher engine / pure command mode |
| `/model [id\|default]` / `/effort [low\|medium\|high\|default]` | Override model or reasoning effort for the currently bound session (does not modify global CLI config) |
| `/handoff [clear\|unlink]` (`/交接`) | Inspect/export Antigravity desktop sibling sync, manually clear workspace rule (also auto-cleaned after desktop reads it), or unlink pair |
| `/last` / `/last file` | Re-send last long output / deliver full output as a file |
| `/clean` / `/id` | Clear staged attachments / show the full session ID and working directory |
| `/balance` | Show the DeepSeek balance and Antigravity quota when enabled. Sign in to the `agy` CLI separately. Quota results are cached for five minutes. |
| `/approve <code>` / `/deny <code> [reason]` | Approve or reject a pending Antigravity Desktop prompt (aliases `/y`, `/n`, `/reject`, `/审批`, `/批准`, `/拒绝`) |
| `/notebook` / `/reset` | View shared notebook / start a fresh dispatcher page (notebook preserved) |

---

## Desktop & CLI Interop + Branch Handoff

| Engine | Desktop & CLI Storage | Recommended Workflow |
|---|---|---|
| **Claude Code (`cc`)** | CLI, VS Code & **Claude Desktop Code (Local Mode)** share `projects/*.jsonl` (auto-merges custom `CLAUDE_CONFIG_DIR` with `~/.claude` & reads desktop titles) | Bind directly with `/u`; use `/fork` or branch handoff if open on desktop |
| **DeepSeek Harness (`dsh`)** | Shares `~/.dsh/sessions/` via ACP | Resume directly with `/u` or start with `/new dsh` |
| **Antigravity (`agy`)** | Desktop (`~/.gemini/antigravity/`) and CLI (`~/.gemini/antigravity-cli/`) use isolated stores | Lists desktop sessions as read-only to prevent corruption; use **Branch Handoff** for 1-to-1 bidirectional incremental sync |
| **Codex CLI (`codex`)** | CLI & desktop share `~/.codex/sessions/**/rollout-*.jsonl` (`CODEX_HOME`) | Resume with `/u`, create with `/new codex`; defaults to `workspace-write` sandbox |
| **OpenCode (`opencode`)** | CLI & desktop share lock-free read-only `opencode.db` (`XDG_DATA_HOME`) | Resume with `/u` or `/new opencode` (alias `/h oc`) |

### Antigravity Desktop 1-to-1 Sibling & Bidirectional Incremental Sync
1. **Create a sibling on the go**: Run `/h agy`, pick a read-only desktop session, and hand it off to a new `agy` or `cc` session. YuanRelay resolves the exact workspace via lock-free read-only SQLite and registers a persistent 1-to-1 sibling (`data/handoffs/index.json`).
2. **Lossless or checkpoint-backed context**: Transcripts ≤ 12,000 chars transfer verbatim; longer ones reuse official `/compact` checkpoints first (0 extra model calls) or roll-summarize older turns while preserving the latest 4 turns verbatim.
3. **Mobile → Desktop zero-command sync (auto-cleaned after read)**: Every completed sibling turn silently refreshes `<workspace>/.agents/rules/projectyuan-remote-handoff.md` (`trigger: always_on`, ≤ 12 KB) and adds it to `.git/info/exclude` (never touches `.gitignore`, zero `git status` noise). Once the original desktop session completes a new turn and absorbs the update, YuanRelay automatically removes the rule file and exclude entry.
4. **Desktop → Mobile incremental sync**: Returning to mobile and resuming the same sibling automatically injects only new desktop turns since the last watermark (0 bytes if unchanged).
5. **Cleanup**: `/handoff clear` removes the rule file and exclude entry cleanly; `/handoff unlink` unlinks the pair without deleting any session.

---

## Customize the dispatcher

The shared [dispatcher instructions](dispatch/charter.md) define how tools and confirmations work. Keep personal preferences in the local data folder so you can update the shared instructions independently.

1. Open **Overview** and select **Edit persona**. The launcher creates `data/persona.md` from the [example](dispatch/persona.example.md) if needed. You can also copy the example yourself.
2. Describe your preferred tone and form of address. Use **Edit profile** to set background information in `data/profile.md`.
3. Save your changes. The dispatcher reads them on the next turn. Keep the `data` directory when upgrading. Never put credentials in these files.

## Telegram (Beta)

Telegram is off by default. Local simulations cover polling, group commands, message splitting and attachment transfers. Live Telegram delivery has not been verified. If you report a problem, include steps to reproduce it and a redacted error message. Omit bot tokens, account IDs and private chats.

## Security Defaults & Notes

- **Single-user DM allowlist**: Only IDs listed in each channel's `allowUsers` can interact; group chats are hard-blocked for `agy` dispatcher and work sessions.
- **Least privilege**: Dispatcher only exposes read/web & `relay_*` MCP tools (no generic file write tools). Cross-session handoffs and workspace file sends require explicit user confirmation. Sensitive files (`config.json`, tokens, `persona.md`, `profile.md`, `charter.md`) are hard-blocked (403).
- **Risk notice**: Third-party QQ OneBot clients (NapCat/SnowLuma) carry account ban risks — prefer official Feishu / Discord bots or a secondary QQ account. Never store secrets in `data/memory.json`, `data/profile.md`, or `data/persona.md`.

---

## Roadmap

- **v1.1.0** supports five work engines, four messaging channels, bilingual runtime messages, and opt-in Antigravity Desktop continuation with mobile 4-digit approvals. Telegram remains in beta.
- **Maintenance focus**: Future work prioritizes stability and compatibility fixes for real daily workflows. Optional API dispatcher, permission presets, and local alerts are deferred and outside the current release.

## License

- **From v1.1.0 onward**, repository source & `dispatch/charter.md` are licensed under **FSL-1.1-MIT** ([LICENSE](LICENSE)): free for internal and commercial self-use, prohibits competing commercial distribution, and converts automatically to MIT two years after each version's release date.
- **Earlier releases (`v1.0.0`–`v1.0.1`)** remain permanently under their original **MIT** license.
- Bundled `node.exe`: Node.js MIT & bundled licenses ([third-party/node-LICENSE](third-party/node-LICENSE)).
- Rebuild launcher anytime with zero external SDKs: `powershell -ExecutionPolicy Bypass -File tools\tray\build.ps1` (requires Windows built-in `.NET Framework 4.x`).
