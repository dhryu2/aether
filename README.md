<p align="center">
  <img src="deploy/readme/chamding.png" alt="" width="116">
</p>

<h1 align="center">Aether</h1>

<p align="center">
  <strong>A self-hosted chat window for AI coding agents</strong>
</p>

<p align="center">
  English · <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <a href="https://github.com/dhryu2/aether/actions/workflows/ci.yml"><img src="https://github.com/dhryu2/aether/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-18181b" alt="Apache 2.0 license"></a>
  <img src="https://img.shields.io/badge/macOS-Apple%20Silicon-bd3e18" alt="macOS Apple Silicon">
  <img src="https://img.shields.io/badge/Windows-64--bit-bd3e18" alt="Windows 64-bit">
  <img src="https://img.shields.io/badge/Node.js-24-18181b" alt="Node.js 24">
</p>

<p align="center">
  <a href="https://aether.dhryu.dev"><strong>Website</strong></a> · <a href="https://aether.dhryu.dev/#install"><strong>Download for macOS &amp; Windows</strong></a> · <a href="https://github.com/dhryu2/aether/releases"><strong>Releases</strong></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="deploy/readme/hero-en-dark.png">
    <img src="deploy/readme/hero-en-light.png" alt="The Aether window. The list on the left shows work awaiting approval, and the conversation on the right shows a file edit approval card." width="100%">
  </picture>
</p>

Aether is a lightweight self-hosted chat and terminal hub for AI coding agents. Instead of running a heavy Electron window or juggling raw terminals, you keep a small background server on your own machine, work in a structured chat UI (or install it as a standalone web app), review diffs inline, and drop into the live CLI terminal whenever you need it.

**Why Aether?**

- **Lightweight always-on server, no Electron** — Runs quietly from your menu bar, system tray, or Linux `systemd` (no heavy bundled browser), and keeps processing queued messages even when you close the tab.
- **Chat UI + live CLI terminal in one click** — Answer approvals, questions, and inline diff comments in chat, then toggle any live session into its native CLI terminal and back without losing context.
- **Multi-agent & vendor-neutral** — Use Claude Code, Codex, Grok, Antigravity, Ollama, and any ACP-compatible agent side by side, and hand off work with your decisions intact when one hits a usage limit.
- **Local-first & zero telemetry** — No Aether account, no usage statistics sent anywhere, everything stored in a single local SQLite database with backup/restore and full JSON export.

## Features

- **A chat window, with a terminal one click away** — Files the AI read and commands it ran appear as cards. Need the raw CLI? Switch the live session into the built-in terminal view and return to chat anytime.
- **Check what changed, line by line** — When a turn changes something, a one-line receipt lists the changed files, failed commands and remaining to-dos. Open a diff, comment on a line and send your comments back to the AI.
- **A project panel beside the chat** — Switch branches, commit, push, open a pull request (with the GitHub CLI) and hand a failed CI log to the AI. Browse the file tree, run your project's commands with live output (up to 30 minutes), and share notes and a checklist with the AI.
- **No account, on your own computer** — There is no Aether account to sign up for (you still sign in to the AI tool you use). Conversations are stored locally, and you can back them up and restore them in Settings.
- **No telemetry** — Aether sends no usage statistics. Your conversations go to the AI service you choose, which follows its own data policy. Other outside requests can happen: installed releases contact the download site to check for new versions, push notifications and voice input use your browser's services, and webhook or ntfy notifications go where you point them. Settings shows which of these are on, and you can export all your conversations as JSON.
- **See how long work has waited** — The list shows which work is waiting for you and for how long, with a dedicated Waiting inbox on mobile. When the AI needs you to check something it cannot see, such as a real device, it asks with a check card.
- **Several AIs, one window** — Choose the AI for each piece of work and keep several open side by side. When one hits its usage limit, hand the work to another right away, along with the decisions you made.
- **Separate copies for parallel work** — Give a task its own copy of a Git project (git worktree). Pick the starting branch, run setup and cleanup scripts you approved, see in advance when two copies touch the same file, and merge the result back.
- **Keeps going when you step away** — Messages typed while the AI is busy are saved on the server and sent in order, even if you close the screen. Rewind a conversation together with its files, and get notified through a webhook or ntfy.

## <img src="deploy/readme/chamding-happy.png" alt="" height="32" align="top"> Screenshots

<table>
<tr>
<td width="42%" valign="middle">

### Answer in place

When the AI asks a question or needs approval, a card appears in the conversation. Pick an option or type your own answer.

</td>
<td width="58%"><picture><source media="(prefers-color-scheme: dark)" srcset="deploy/readme/question-en-dark.png"><img src="deploy/readme/question-en-light.png" alt="A question card asking how much to test" width="100%"></picture></td>
</tr>
<tr>
<td colspan="2">

### Several AIs, side by side

Open work handed to different AIs side by side and follow it together.

<picture><source media="(prefers-color-scheme: dark)" srcset="deploy/readme/split-en-dark.png"><img src="deploy/readme/split-en-light.png" alt="Two pieces of work open side by side. One is awaiting approval and the other is working." width="100%"></picture>

</td>
</tr>
<tr>
<td colspan="2">

### Your project beside the chat

Open the project panel on desktop to read diffs and comment on lines, commit, push and open pull requests, browse the code, run commands, and keep notes without leaving the conversation.

<picture><source media="(prefers-color-scheme: dark)" srcset="deploy/readme/review-en-dark.png"><img src="deploy/readme/review-en-light.png" alt="Three-column desktop layout with the project panel showing the branch, a pull request and a file diff with line comments beside the chat" width="100%"></picture>

</td>
</tr>
<tr>
<td colspan="2">

### Switch to the terminal whenever you need it

Toggle any session into its live AI CLI terminal and return to the structured chat view when you are done. You can also open the server computer's default shell (Server terminal) from Settings > Server info or sign-in prompts. On phones, a special key bar and touch scrolling come built in.

<picture><source media="(prefers-color-scheme: dark)" srcset="deploy/readme/terminal-en-dark.png"><img src="deploy/readme/terminal-en-light.png" alt="Live interactive CLI terminal view opened directly from an Aether session" width="100%"></picture>

</td>
</tr>
<tr>
<td width="42%" align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="deploy/readme/phone-en-dark.png"><img src="deploy/readme/phone-en-light.png" alt="An approval card in a phone browser" width="280"></picture></td>
<td width="58%" valign="middle">

### The same screen on your phone

By default, Aether opens only on the computer it is installed on. Install Tailscale on the computer and your phone, sign in to the same account, then turn on Use on your phone in Settings > Server info to get the same screen in your phone browser—complete with swipe navigation, a Waiting inbox, and a mobile terminal key bar. It will not open while the computer is asleep, so turn off automatic sleep in its power settings.

</td>
</tr>
</table>

The projects and conversations in these screenshots are made-up examples.

## Supported AI tools

Aether does not include any AI tool. Install the ones you want to use first and sign in to each from its own terminal program. Aether never signs in for you or relays your subscription login. Checking each service's terms of use is up to you.

- Claude Code
- Codex
- Grok
- Antigravity
- Ollama

Other agents that speak ACP (Agent Client Protocol) can be added in Settings and used without a restart.

## <img src="deploy/readme/chamding.png" alt="" height="32" align="top"> Getting started

### Install the app

Download the installer for your system from <https://aether.dhryu.dev>.

- **macOS (Apple Silicon):** Open the `.dmg` file and drag Aether into your Applications folder. On first launch, if macOS warns that the app is not signed, open System Settings > Privacy & Security and click "Open Anyway". If it is still blocked and you downloaded the file from the official site (check the SHA256 checksum on the download page), you can clear the quarantine flag in Terminal:

  ```bash
  xattr -rd com.apple.quarantine /Applications/Aether.app
  ```
- **Windows (64-bit):** Run the `.exe` installer (no administrator rights needed). If Windows SmartScreen warns you, click "More info" and then "Run anyway". Once installed, Aether runs from the system tray.

To use Aether in its own window instead of a browser tab, install it as a web app from the Chrome or Edge address bar or from Settings > General (the Aether tray app still needs to be running).

Installers are available for macOS (Apple Silicon) and Windows (64-bit). There is no Linux installer; on Linux, run Aether from source as a headless server.

### Run from source

Node.js 24 is required. From the repository root, run it from source:

```bash
npm --prefix web ci --include=dev
npm --prefix web run build
npm --prefix server ci --include=dev
npm --prefix server start
```

Open <http://127.0.0.1:8787> in your browser. To change settings, copy [`server/.env.example`](server/.env.example) to `server/.env` and edit it.

Run the tests with:

```bash
npm --prefix server test
```

### Linux headless server (systemd)

You need Node.js 24 and build tools for the terminal module (`python3`, `make`, `g++`). Run this as a regular user, not root:

```bash
npm --prefix web ci --include=dev
npm --prefix web run build
npm --prefix server ci --include=dev
bash deploy/linux/install-systemd.sh   # add --dry-run to only print the unit
loginctl enable-linger "$USER"         # keep it running after you log out
```

The service starts with a first-run setup screen that listens only on `127.0.0.1`. To reach it from your own computer, forward the port over SSH, then open the address stored in the setup file:

```bash
ssh -L 8787:127.0.0.1:8787 user@server   # on your computer
cat ~/.config/aether/setup-url.txt       # on the server
```

If the address uses a different port, forward that port instead. Settings are kept in `~/.config/aether` and data in `~/.local/share/aether` (`XDG_CONFIG_HOME` and `XDG_DATA_HOME` are honored). Logs: `journalctl --user -u aether`. To reset a forgotten password, run `node --import tsx start.ts --reset-password` inside `server/`.

## Access and security

- **By default:** Aether binds only to `127.0.0.1` (this computer). Packaged installers set up password authentication during first run; running from source starts with `AETHER_AUTH_MODE=off` and refuses to bind outside loopback unless authentication is enabled.
- **Built-in guardrails:** All `/api` routes enforce `Host` and cross-origin checks, server secrets are stripped before spawning AI child processes, and sensitive files (`.env`, `.ssh`, private keys) are excluded from folder picking and redacted in saved transcripts. In `password` mode, high-impact actions (terminals, project commands, custom ACP agents, Git push/PR, backups, remote access) require a fresh 5-minute password/passkey re-confirmation.
- **Optional locks:** Set `AETHER_REMOTE_TERMINAL=0` or `AETHER_REMOTE_SHELL_COMMANDS=0` to block remote terminals and shell commands, and `AETHER_ALLOWED_ROOTS` to restrict workspace folders. See [`SECURITY.md`](SECURITY.md) for the full threat model, defense layers, and vulnerability reporting.
- **If you forget your password:** On the installed computer, reset it from a terminal (macOS) or run `bin\reset-password.cmd` inside the install folder (Windows), then enter the new password twice. You do not need to stop the server first. Changing the password signs out every device, so sign in again with the new one.

  ```bash
  # macOS
  /Applications/Aether.app/Contents/Resources/core/node/bin/node /Applications/Aether.app/Contents/Resources/core/server/index.mjs --reset-password
  ```
- **From other devices:** Do not expose it directly to the internet. Keep it inside Tailscale, as Use on your phone does. If you run from source, turn on authentication with `AETHER_AUTH_MODE` in `server/.env` first. See [`server/.env.example`](server/.env.example) for the options.
- **Be careful:** AI agents can edit files and run commands on this computer. Check your approval settings before you use it.

## License

Code is licensed under the [Apache License 2.0](LICENSE). Third-party notices are in [`NOTICE`](NOTICE).

The Aether name, logos, and character artwork are not covered by this license. To distribute a modified version, replace those files and use a different name. See [`BRAND.md`](BRAND.md) for details.
