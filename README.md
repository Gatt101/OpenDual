<p align="center">
  <img src="docs/assets/banner.png" alt="OpenDual — One human. Two presences. An open-source, self-hosted personal AI agent that works with you, for you, and on your behalf." width="100%">
</p>

<p align="center">
  <a href="https://github.com/Gatt101/OpenDual/actions/workflows/ci.yml"><img src="https://github.com/Gatt101/OpenDual/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-A79BCF?labelColor=121214" alt="License: Apache-2.0"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A524-A79BCF?labelColor=121214" alt="Node.js 24 or later">
  <img src="https://img.shields.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Android-A79BCF?labelColor=121214" alt="Windows, macOS and Android">
  <img src="https://img.shields.io/badge/status-building%20in%20public-A79BCF?labelColor=121214" alt="Building in public">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#what-works-today">What works today</a> ·
  <a href="#choose-your-model">Models</a> ·
  <a href="#how-it-fits-together">Architecture</a> ·
  <a href="#safety-by-design">Safety</a> ·
  <a href="#development">Development</a>
</p>

---

<img src="docs/assets/logo.svg" alt="" width="56" align="left">

**OpenDual is your open-source digital counterpart.** It is a personal AI agent that runs on your own machine. It does real work with tools, remembers what matters to you, keeps track of what you promised, and uses only what you gave it. You talk to it from the desktop, the terminal or your phone, and you choose the model it thinks with.

<br clear="left">

## What works today

| | |
|---|---|
| 💬 **Chat that gets things done** | A desktop app and a terminal client. Replies stream in, and a run timeline shows every tool call, decision and outcome. |
| 🧑‍💼 **One Dual, bots for each part of your work** | Say what you do, such as senior engineer, founder or sales. Your Dual takes on your standards and voice, and its bots each do one job: a code reviewer, a status reporter, an inbox sorter. |
| ✋ **You choose what each bot can use** | A new bot that works with files, or whose job you describe yourself, can read and save in the one folder you choose. Apps, the web and a browser stay off until you turn them on. It uses what it has without asking again, until it has read something others wrote, such as an email. Then it asks before it sends anything, though it can still look things up on the web. Its activity shows everything it did. |
| 🎙️ **Takes part in meetings** | Through [OpenMeet](https://github.com/Chirag363/OpenMeet), which you run yourself, your Dual joins Google Meet and Zoom calls. It answers aloud when someone says its name, and writes notes when the call ends. You choose whether it asks you before it speaks. [How to set it up](docs/guide.md#join-meetings) |
| 🧠 **Personal memory** | An editable `owner.md` profile, facts it remembers, recalls and forgets on request, and automatic compaction of long conversations. |
| ⏰ **Reminders and follow-ups** | "Remind me at…", scheduled routines, and a ledger of the commitments you made, with follow-up drafts for you to approve. |
| 🛠️ **Tools and MCP** | A project folder you choose, for reading and saving files and reviewing code changes. Web search through your own model when it has one, web pages by address, a private browser you can watch and take over, a desktop shell tool, and any MCP server you add in Settings. |
| 📱 **Your phone, paired** | An Android app reaches your desktop over an end-to-end encrypted channel after a QR pairing. You can set up your Dual, chat with any of your bots, add and change them, run your automations, and see who is working or waiting for you. |
| 🔌 **Any model** | Claude, OpenAI, a dozen OpenAI-compatible services, local models through Ollama or LM Studio, or **your ChatGPT subscription**. |
| 🧪 **Evals** | Scripted scenarios cover every guard and policy outcome. A real run can be turned into a redacted regression test. |

## Quick start

### Download for Windows

Download the installer from [GitHub Releases](https://github.com/Gatt101/OpenDual/releases) and run it. There is no account to create. On first run, OpenDual asks for your name, helps you connect a model and lets you choose a project folder, then suggests a first task. You won't need a terminal. [Install OpenDual on Windows](docs/install.md) covers updates, uninstalling, where your data lives and how to report a problem. The [guide](docs/guide.md) covers each feature; your Dual reads the same text when you ask it how to do something. OpenDual is in beta: pick the newest version on that page, and read its notes for what works and what it does without asking.

On a Mac there is no download yet. You can build the app yourself; it is not signed by an Apple developer. See [On a Mac](docs/install.md#on-a-mac).

### Download for Android

The phone app works with OpenDual on your computer or server. On a 64-bit phone, download the file that ends in `-android.apk` from [GitHub Releases](https://github.com/Gatt101/OpenDual/releases) and open it. Then [pair the phone](docs/guide.md#use-your-phone).

### Install on a server

Run OpenDual on your own server, so automations keep running when your computer is off. With Docker, start it from two files, then add the server in the desktop app and set it up there, or use it in your browser with the same screens. See [Run OpenDual on a server with Docker](docs/docker-install.md). To install without Docker on Ubuntu 24.04, see [Install OpenDual on a VPS](docs/vps-install.md).

### From source

You need [Node.js](https://nodejs.org) 24 or later and [pnpm](https://pnpm.io).

```sh
git clone https://github.com/Gatt101/OpenDual.git
cd OpenDual
pnpm install --frozen-lockfile
```

#### Desktop app (Windows and macOS)

```sh
pnpm desktop
```

The development app rebuilds and restarts when its source changes. Unsaved work in the app may be lost on restart.

First-run setup asks who you are and what you do, suggests areas and bots for your work, then asks which model to use and what the bots may reach. It checks that an API key or a local model answers before you continue, and ends with a first job to send. If something goes wrong later, open **Settings → Status**.

To build the Windows installer, run `pnpm desktop:package`. It writes `apps/desktop/dist/installer/OpenDual-Setup-<version>-x64.exe`. On a Mac, `pnpm desktop:package:mac` writes a `.dmg` for Apple silicon and one for Intel to the same folder.

#### Terminal

Set `ANTHROPIC_API_KEY` (or see [Choose your model](#choose-your-model)), start the host, and chat from a second terminal:

```sh
pnpm host     # terminal 1: the local host
pnpm chat     # terminal 2: the chat client
```

To talk to one of your bots, run `pnpm chat --counterpart Atlas`. `pnpm chat --list` shows who you have, by area. Bots and what they may use are saved by the host, so chats here follow the same rules as the desktop.

For a single terminal, run `pnpm chat --direct`. It has no bots: it is a standalone assistant with its own basic tools. Conversations, notes and run logs stay in `.opendual/`.

#### Phone

In the desktop app, open **Settings → Phone**, turn phone access on and choose **Pair a phone**. Install the [Android app](#download-for-android), or run `pnpm mobile` to start it with Expo, then scan the code. The phone and the computer must be on the same network.

#### Another computer

In the desktop app, open **Settings → Other devices** and turn it on, then choose **Add a computer**. On the other computer, open the address in a browser and enter the code. Both need [Tailscale](https://tailscale.com/download), signed in with the same account, and the first computer must stay on.

#### Browser

```sh
pnpm host     # terminal 1: the local host
pnpm web      # terminal 2: builds the page and prints a link that signs you in once
```

Open the link on the same computer, in Chrome, Edge or Firefox. The page is served to that computer only. Whoever is signed in there can do what you can, and have your bots run commands on that computer.

## Choose your model

Pick a provider in **Settings**. The model list shows the models that provider offers.

| Kind | Providers |
|---|---|
| **Anthropic** | Claude, with an API key |
| **ChatGPT subscription** | The models in your plan: choose **Connect ChatGPT** and sign in on OpenAI's page, with no API key |
| **API-key services** | OpenAI, OpenCode Console, OpenCode Go, OpenRouter, Google Gemini, Groq, DeepSeek, Mistral, xAI (Grok), Together AI, Fireworks, Cerebras |
| **On your computer** | Ollama and LM Studio, with no key |
| **Anything else** | Any server that speaks OpenAI chat completions |

- **Keys:** each server keeps its own key, encrypted on your device. A key is sent only to the server it was saved for, and only over https unless that server runs on your machine.
- **OpenAI:** OpenAI itself is called through its current Responses API. Every other service uses chat completions.

<details>
<summary><b>Configure the host from the environment</b></summary>

```sh
OPENDUAL_PROVIDER=openai-compatible           # anthropic, openai-compatible or codex
OPENDUAL_BASE_URL=http://localhost:11434/v1   # Ollama; leave unset for OpenAI
OPENDUAL_MODEL=llama3.2
OPENAI_API_KEY=...                            # not needed for local servers
```

Settings saved in the app take precedence. `OPENAI_API_KEY` from the environment goes only to `OPENDUAL_BASE_URL`, or to OpenAI when that is unset.
</details>

<details>
<summary><b>Use your ChatGPT subscription</b></summary>

Choose **ChatGPT subscription**, then **Connect ChatGPT**. Your browser opens OpenAI's sign-in page; pick your account and OpenDual shows it as connected. This goes through OpenAI's Codex, which needs to be installed: the Codex app, or the `codex` CLI on your PATH. You can override the program with `OPENDUAL_CODEX_PATH`.

- **Sign-in:** it belongs to OpenDual alone. Codex in your terminal keeps its own, and neither uses the other's. You sign in on OpenAI's page, so OpenDual never sees your password. Codex keeps the sign-in in OpenDual's data folder on this computer; **Disconnect** removes it.
- **Only the model:** tools, apps, MCP servers, memory and approvals are OpenDual's, the same as with any other model. Codex's own tools, file access and servers are switched off.
- **Apps:** apps you connected in ChatGPT are not used. Connect them in **Settings → Apps** or **Settings → MCP servers**, so OpenDual's approvals cover them.

Claude subscriptions are not supported: Anthropic does not allow other apps to offer Claude account sign-in without its approval. Claude works with an API key.
</details>

## How it fits together

```mermaid
flowchart LR
  subgraph you["You"]
    D["Desktop app"]
    C["Terminal client"]
    P["Android app"]
  end
  P -- "end-to-end encrypted, paired by QR" --> K["Companion"]
  D -- "loopback + token" --> H
  C -- "loopback + token" --> H
  K -- "loopback + token" --> H
  subgraph machine["Your machine"]
    H["Host<br/>agent loop · approvals · memory · scheduler"]
    S[("SQLite")]
    H --- S
  end
  H --> M["Model providers<br/>Claude · OpenAI · ChatGPT plan · compatible · local"]
  H --> T["Tools<br/>workspace · web · shell · MCP"]
  H --> O["OpenMeet<br/>Google Meet · Zoom"]
```

For the full design, including where OpenDual is heading, see [docs/architecture.md](docs/architecture.md).

The **host** listens only on your own machine. Phones never reach it directly: a separate **companion** process faces the network, and it speaks to paired phones over an encrypted channel.

<details>
<summary><b>Repository layout</b></summary>

| Path | What it is |
|---|---|
| `packages/core` | The portable agent loop, guards, policy and model providers |
| `packages/protocol` | Shared schemas for the host API and events |
| `packages/tools` | Workspace, web and shell tools, and the MCP client |
| `packages/secure-channel` | The encrypted channel used for paired phones |
| `packages/conversation` | Conversation state shared by the desktop and the phone |
| `packages/host-client`, `packages/companion-client` | Clients for the host and the companion |
| `apps/host` | The local host: storage, runs, approvals, memory, scheduling, Codex |
| `apps/desktop` | The Electron desktop app |
| `apps/cli` | The terminal client |
| `apps/companion` | The process that lets paired phones reach the host |
| `apps/mobile` | The Android app (React Native and Expo) |
</details>

## Safety by design

- **You give access, bot by bot:** bots that work with files, and ones whose job you describe yourself, can read and save in the folder you choose, and everything else is off until you turn it on. You can switch any of it off, and a paired phone can never turn anything on. Tools you turned on run without asking, including ones that send or change things.
- **What others write is not your permission:** once a chat has read an email, an app, a web page or an MCP server's answer, the bot asks before it sends anything, runs a command, sets up an automation or changes its memory. Looking things up on the web still needs no question. You can allow everything for that chat.
- **New bots need your yes:** a new bot suggested in chat always waits for your yes.
- **Bounded runs:** every run has guards for step limits, token budgets, deadlines, repeated calls and error streaks, plus a provider circuit breaker.
- **Local and private:** the host listens only on loopback, keys are encrypted with the operating system's credential store, and provider errors are redacted before they are saved or shown.
- **Your data stays yours:** conversations, memory and logs live in a local SQLite database and data folder that only you can read.

## Development

```sh
pnpm test            # unit and integration tests
pnpm lint            # oxlint
pnpm typecheck       # TypeScript, including the mobile app
pnpm eval            # scripted evaluation scenarios, report in eval-report.md
pnpm desktop:smoke   # end-to-end check of the desktop app
```

The stack is TypeScript (ESM) on Node.js 24, with pnpm workspaces, vitest, oxlint and zod. The core imports no Node built-ins, so it also runs in Electron and React Native.

## The vision

Beyond a meeting assistant. Beyond a chatbot.

OpenDual brings the autonomy of personal AI agents like OpenManus, OpenClaw and Hermes together with interactive meeting experiences, in one open-source digital counterpart. Your Dual already joins calls, answers in them and writes the notes. Next on the way:

- **Proactive in the call:** it speaks up when it has something the discussion needs, not only when asked.
- **Intelligent follow-ups:** it acts on the next steps you approve, straight from its notes.

## Status

OpenDual is in early development and is built in public. Everything under [What works today](#what-works-today) runs now. [The vision](#the-vision) describes where it is going.

⭐ Star the repository to follow the journey.

## License

[Apache-2.0](LICENSE). The app and provider logos belong to their owners, who do not endorse OpenDual; see [their sources and rules](apps/desktop/src/renderer/logos/README.md).
