<p align="center">
  <img src="docs/assets/banner.png" alt="OpenDual — One human. Two presences. An open-source, self-hosted personal AI agent that works with you, for you, and on your behalf." width="100%">
</p>

<p align="center">
  <a href="https://github.com/Gatt101/OpenDual/actions/workflows/ci.yml"><img src="https://github.com/Gatt101/OpenDual/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-cdeb97?labelColor=242923" alt="License: Apache-2.0"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A524-cdeb97?labelColor=242923" alt="Node.js 24 or later">
  <img src="https://img.shields.io/badge/platform-Windows%20%C2%B7%20Android-cdeb97?labelColor=242923" alt="Windows and Android">
  <img src="https://img.shields.io/badge/status-building%20in%20public-cdeb97?labelColor=242923" alt="Building in public">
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

**OpenDual is your open-source digital counterpart.** It is a personal AI agent that runs on your own machine. It does real work with tools, remembers what matters to you, keeps track of what you promised, and asks before it acts. You talk to it from the desktop, the terminal or your phone, and you choose the model it thinks with.

<br clear="left">

## What works today

| | |
|---|---|
| 💬 **Chat that gets things done** | A desktop app and a terminal client. Replies stream in, and a run timeline shows every tool call, decision and outcome. |
| ✋ **You approve the actions** | Each tool has an action class (read, write, external, commitment). You decide what is allowed, what asks first, and what is never allowed. |
| 🧠 **Personal memory** | An editable `owner.md` profile, facts it remembers, recalls and forgets on request, and automatic compaction of long conversations. |
| ⏰ **Reminders and follow-ups** | "Remind me at…", scheduled routines, and a ledger of the commitments you made, with follow-up drafts for you to approve. |
| 🛠️ **Tools and MCP** | A workspace folder for files, web fetch, a shell that asks before every command, and any MCP server listed in `tools.json`. |
| 📱 **Your phone, paired** | An Android app reaches your desktop over an end-to-end encrypted channel after a QR pairing. You can chat and approve actions from the phone. |
| 🔌 **Any model** | Claude, OpenAI, a dozen OpenAI-compatible services, local models through Ollama or LM Studio, or **your ChatGPT plan through Codex**. |
| 🧪 **Evals** | Scripted scenarios cover every guard and policy outcome. A real run can be turned into a redacted regression test. |

## Quick start

### Download for Windows

Download the installer from [GitHub Releases](https://github.com/Gatt101/OpenDual/releases) and run it. On first run, OpenDual asks for your name and time zone and helps you connect a model. It then walks you through a first task that shows how approvals work. You won't need a terminal. [Install OpenDual on Windows](docs/install.md) covers updates, uninstalling, where your data lives and how to report a problem. The first beta installer is not published yet. Until it is, run OpenDual from source.

### From source

You need [Node.js](https://nodejs.org) 24 or later and [pnpm](https://pnpm.io).

```sh
git clone https://github.com/Gatt101/OpenDual.git
cd OpenDual
pnpm install --frozen-lockfile
```

#### Desktop app (Windows)

```sh
pnpm desktop
```

First-run setup asks who you are and which model to use. It looks for Codex if you have a ChatGPT plan, and it tests an API key or a local model before you continue. Then try saving a note and approve the write. If something goes wrong later, open **Settings → Status**.

To build an installer, run `pnpm desktop:package`. It writes `apps/desktop/dist/installer/OpenDual-Setup-<version>-x64.exe`.

#### Terminal

Set `ANTHROPIC_API_KEY` (or see [Choose your model](#choose-your-model)), start the host, and chat from a second terminal:

```sh
pnpm host     # terminal 1: the local host
pnpm chat     # terminal 2: the chat client
```

For a single terminal, run `pnpm chat --direct`. Conversations, notes and run logs stay in `.opendual/`.

#### Phone

In the desktop app, open **Settings → Phone**, turn phone access on and choose **Pair a phone**. Run `pnpm mobile` to start the Android app with Expo, then scan the code. The phone and the computer must be on the same network.

## Choose your model

Pick a provider in **Settings**. The model list shows the models that provider offers.

| Kind | Providers |
|---|---|
| **Anthropic** | Claude, with an API key |
| **Your ChatGPT plan** | Codex: runs your own Codex, signed in with ChatGPT, with no API key |
| **API-key services** | OpenAI, OpenRouter, Google Gemini, Groq, DeepSeek, Mistral, xAI (Grok), Together AI, Fireworks, Cerebras |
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
<summary><b>Codex: use your ChatGPT plan</b></summary>

Choose **Codex** and OpenDual hands each message to your own installed Codex: the Codex app, or the `codex` CLI on your PATH. You can override the program with `OPENDUAL_CODEX_PATH`.

- **Sign-in:** Codex uses its own ChatGPT sign-in, so sign in with Codex first. OpenDual never sees that sign-in, and it keeps API keys out of Codex's environment.
- **Approvals:** Codex runs its own tools inside its own sandbox, so OpenDual's approval policy does not apply inside a Codex run.
- **Workspace access:** Codex starts read-only. Use **Allow workspace edits** above the chat box to let it write inside the workspace, and **Open workspace** to find the files.
- **Reminders and follow-ups:** reminders are delivered as plain messages. Follow-up drafts need an API-key provider.

Claude Pro and Max subscriptions are not supported: Anthropic does not allow other apps to sign in with Claude.ai accounts.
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
  H --> M["Model providers<br/>Claude · OpenAI · compatible · local"]
  H --> X["Codex<br/>(your ChatGPT plan)"]
  H --> T["Tools<br/>workspace · web · shell · MCP"]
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

- **Approvals first:** writes, external actions and commitments ask by default. Commitments always ask, and a follow-up draft is never sent on its own.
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

OpenDual brings the autonomy of personal AI agents like OpenManus, OpenClaw and Hermes together with interactive meeting experiences, in one open-source digital counterpart. Next on the way:

- **Live meeting participation:** Dual joins meetings alongside you, or on your behalf with your permission.
- **Real-time interaction:** you talk with your agent during the meeting, not just after it.
- **Intelligent follow-ups:** it captures decisions, summarizes discussions and acts on the next steps you approve.

## Status

OpenDual is in early development and is built in public. Everything under [What works today](#what-works-today) runs now. [The vision](#the-vision) describes where it is going.

⭐ Star the repository to follow the journey.

## License

[Apache-2.0](LICENSE)
