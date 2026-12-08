<p align="center">
  <img src="web/src/assets/chamding-idle.webp" alt="" width="110">
</p>

<h1 align="center">Aether</h1>

<p align="center">
  <strong>A self-hosted chat window for AI coding agents</strong>
</p>

<p align="center">
  English · <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache%202.0-0068d1" alt="Apache 2.0 license"></a>
  <img src="https://img.shields.io/badge/macOS-Apple%20Silicon-0068d1" alt="macOS Apple Silicon">
  <img src="https://img.shields.io/badge/Node.js-24-0068d1" alt="Node.js 24">
</p>

<p align="center">
  <a href="https://aether.dhryu.dev"><strong>Website</strong></a> · <a href="https://aether.dhryu.dev/#install"><strong>Download for macOS</strong></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="deploy/readme/hero-en-dark.png">
    <img src="deploy/readme/hero-en-light.png" alt="The Aether window. The list on the left shows work awaiting approval, and the conversation on the right shows a file edit approval card." width="100%">
  </picture>
</p>

Aether is an app you install on your own computer. Instead of watching a terminal, you hand work to AI agents in a chat window and answer their questions and approval requests right there.

## Features

- **A chat window, not a terminal** — Files the AI read and commands it ran appear as cards.
- **No account, on your own computer** — There is nothing to sign up for. Conversations are stored on your computer, and you can back them up and restore them in Settings.
- **See how long work has waited** — The list shows which work is waiting for you and for how long.
- **Several AIs, one window** — Choose the AI for each piece of work and keep several open side by side.

## <img src="web/src/assets/chamding-inspect.webp" alt="" height="30" align="top"> Screenshots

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
<td width="42%" align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="deploy/readme/phone-en-dark.png"><img src="deploy/readme/phone-en-light.png" alt="An approval card in a phone browser" width="280"></picture></td>
<td width="58%" valign="middle">

### The same screen on your phone

By default, Aether opens only on the computer it is installed on. Install Tailscale on the computer and your phone, sign in to the same account, then turn on Use on your phone in Settings > Server info to get the same screen in your phone browser. It will not open while the computer is asleep, so turn off automatic sleep in its power settings.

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

## <img src="web/src/assets/chamding-idle.webp" alt="" height="30" align="top"> Getting started

### Install the app

1. Download the Mac `.dmg` from <https://aether.dhryu.dev> and open it.
2. Drag Aether into your Applications folder.
3. The first time you open it, macOS may warn that the app is not signed. Open System Settings > Privacy & Security and click "Open Anyway".

Supported: macOS (Apple Silicon) only. Windows is in progress.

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

## Access and security

- **By default:** Aether is reachable only from the computer it is installed on, and sign-in is off.
- **If you forget your password:** On the installed computer, run the command below in a terminal and enter the new password twice. You do not need to stop the server first. Changing the password signs out every device, so sign in again with the new one.

  ```bash
  /Applications/Aether.app/Contents/Resources/core/node/bin/node /Applications/Aether.app/Contents/Resources/core/server/index.mjs --reset-password
  ```
- **From other devices:** Do not expose it directly to the internet. Keep it inside Tailscale, as Use on your phone does. If you run from source, turn on authentication with `AETHER_AUTH_MODE` in `server/.env` first. See [`server/.env.example`](server/.env.example) for the options.
- **Be careful:** AI agents can edit files and run commands on this computer. Check your approval settings before you use it.

## License

Code is licensed under the [Apache License 2.0](LICENSE). Third-party notices are in [`NOTICE`](NOTICE).

The Aether name, logos, and character artwork are not covered by this license. To distribute a modified version, replace those files and use a different name. See [`BRAND.md`](BRAND.md) for details.
