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
  <a href="#what-it-does">What it does</a> ·
  <a href="#where-you-use-it">Screens</a> ·
  <a href="#get-started">Get started</a> ·
  <a href="#your-data-stays-with-you">Privacy</a> ·
  <a href="#safety-by-design">Safety</a> ·
  <a href="#choose-your-model">Models</a>
</p>

---

<img src="docs/assets/logo.svg" alt="" width="56" align="left">

**OpenDual is your open-source digital counterpart.** It is a personal AI agent that runs on your own computer or server. It does real work with tools, remembers what matters to you, keeps track of what you promised, and uses only what you gave it.

<br clear="left">

<p align="center">
  <a href="docs/assets/demo.mp4"><img src="docs/assets/demo.webp" alt="A 30-second tour of OpenDual. You meet five bots, each with its own job. Remy is asked what customers want most, reads two files, answers with a table and saves a summary. You switch off its web access, then see a week of work that runs on its own." width="100%"></a>
  <br>
  <sub><a href="docs/assets/demo.mp4">Watch it with sound</a> (30 seconds). The company and the answers are made up; the app is real.</sub>
</p>

<p align="center">
  <img src="docs/assets/screens/desktop.png" alt="The desktop app. A bot called Remy read two feedback files, wrote a summary and answered with a table. The panel on the right shows what Remy may use: the project folder and the web." width="100%">
</p>

## What it does

- **A team that knows your work.** Say what you do, such as founder, senior engineer or sales. Your Dual takes on your standards and voice, and its bots each do one job: sort the inbox, review code, write the status note. A bot can share out a bigger task to the others.
- **Real work, in the open.** Bots read and save files in the folder you choose, read PDF, Word, Excel and PowerPoint, search the web, and use the apps you connect, such as Gmail and Calendar. Every step shows in the chat.
- **A browser of its own.** For sites that need clicking or a form, a bot uses a private browser that you can watch and take over. You type passwords yourself, and the bot never sees them.
- **Work that runs on its own.** Reminders, routines and follow-ups on what you promised. If you turn it on, a bot tells you about the emails that matter and drafts a reply.
- **It joins your meetings.** Through [OpenMeet](https://github.com/Chirag363/OpenMeet), which you run yourself, your Dual joins Google Meet and Zoom calls, answers aloud when someone says its name, and writes the notes. [How to set it up](docs/guide.md#join-meetings)
- **Memory you can read.** See what it remembers about you, and delete what you don't want kept.
- **Any model.** Claude, OpenAI, Gemini and more with your own key, your ChatGPT subscription, or a model that runs on your computer.

The [guide](docs/guide.md) covers each feature, and what OpenDual can't do yet.

## Where you use it

Each of these reaches the same bots, chats and memory. The pictures show an invented company and sample answers.

**On your computer**, plan what runs on its own, and when:

<img src="docs/assets/screens/automations.png" alt="The Automations window with a week of planned work: a weekly plan on Monday, a daily overview each weekday and customer feedback on Wednesday." width="100%">

**In a browser**, use the same screens for the OpenDual on your computer or server:

<img src="docs/assets/screens/browser.png" alt="OpenDual in a browser, in dark colours. A bot called Sol wrote a short status note after reading the launch plan." width="100%">

**On your Android phone**, chat with any bot, answer its questions, and see who is working or waiting for you. The phone pairs with a QR code, and the connection is end-to-end encrypted.

**In a terminal**, talk to the same bots:

```text
$ pnpm chat --list
Personal Dual (default) · Founder, Juniper Studio · Ready

Customers
Iris · Inbox sorter · Ready
Otto · Outreach writer · Ready

Running the company
Wren · Weekly planner · Ready
Sol · Status reporter · Ready

Market
Remy · Research analyst · Ready
```

## Get started

### Download for Windows

Download the installer from [GitHub Releases](https://github.com/Gatt101/OpenDual/releases) and run it. There is no account to create. On first run, OpenDual asks for your name, helps you connect a model and lets you choose a project folder, then suggests a first task. You won't need a terminal. [Install OpenDual on Windows](docs/install.md) covers updates, uninstalling, where your data lives and how to report a problem. The [guide](docs/guide.md) covers each feature; your Dual reads the same text when you ask it how to do something. OpenDual is in beta: pick the newest version on that page, and read its notes for what works and what it does without asking.

On a Mac there is no download yet. You can build the app yourself; it is not signed by an Apple developer. See [On a Mac](docs/install.md#on-a-mac).

### Download for Android

The phone app works with OpenDual on your computer or server. On a 64-bit phone, download the file that ends in `-android.apk` from [GitHub Releases](https://github.com/Gatt101/OpenDual/releases) and open it. Then [pair the phone](docs/guide.md#use-your-phone).

### Install on a server

Run OpenDual on your own server, so your Dual stays awake when your computer is off. On a Linux server, run:

```sh
curl -fsSL https://raw.githubusercontent.com/Gatt101/OpenDual/main/deploy/install.sh | sudo sh
```

It asks a few questions about you, helps you connect a model, and ends with a link that opens OpenDual in your browser, over HTTPS at the server's own address. You need no domain name. You can also keep it private, with Tailscale or the desktop app. See [Run OpenDual on a server](docs/docker-install.md). To install without Docker on Ubuntu 24.04, see [Install OpenDual on a VPS](docs/vps-install.md).

### From source

<details>
<summary><b>Run or build it yourself</b></summary>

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

</details>

## Your data stays with you

- **We collect nothing.** There is no OpenDual account, and we run no analytics and no tracking, in the apps or in the installers. We run no server that your chats, files or keys pass through. A few parts made by others contact their own makers; the [privacy policy](docs/code-signing-policy.md#privacy-policy) names them.
- **Downloading tells us nothing about you.** GitHub hosts the downloads, and shows us how many there were, not who made them.
- **No cryptocurrency.** OpenDual has no coin, no token, no wallet and no mining. Anything sold as an "OpenDual coin" is not ours.
- **It is stored where you run it.** Chats, memory and settings stay on your computer or server. The desktop app encrypts your saved keys. Without it, on a server or started from a terminal, they are in a file that only the account running OpenDual can read.
- **You choose what leaves.** What a bot reads to answer you goes to the model provider you picked. Requests to connected apps go through [Composio](https://composio.dev), and the web pages, MCP servers and meetings you use get what they need. Search by meaning is off until you name a service for it, which then gets what your bots remember. With a model on your own computer, your chats don't go to a model provider at all.

You don't have to take our word for it: all the code is in this repository.

### Code signing policy

The Windows installer isn't signed yet. We are applying for free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org). The [code signing policy](docs/code-signing-policy.md) says who approves a release, how it is built, and what the app sends and to whom.

## Safety by design

- **You give access, bot by bot:** bots that work with files, and ones whose job you describe yourself, can read and save in the folder you choose, and everything else is off until you turn it on. You can switch any of it off, and a paired phone can never turn anything on. Tools you turned on run without asking, including ones that send or change things.
- **Your Dual can run commands:** on your own computer, your main Dual has a command line. It runs with your account's rights, so it can reach files outside the project folder. On a server with Docker, bots that work with files run programs in a separate container instead, which has your project folders but not your keys, chats or settings. On a server without Docker, this is off.
- **What others write is not your permission:** once a chat has read an email, an app, a web page or an MCP server's answer, the bot asks before it sends anything, runs a command, sets up an automation or changes its memory. Looking things up on the web still needs no question. You can allow everything for that chat.
- **New bots need your yes:** a new bot suggested in chat always waits for your yes.
- **Work that stops:** limits on tokens, time and repeated errors end a task that goes in circles. You can stop or pause any bot yourself.
- **Closed to the network:** the part that holds your data listens only on the machine it runs on. Phones reach it through a separate, encrypted channel.

## Choose your model

Pick a provider in **Settings**. The model list shows the models that provider offers.

| Kind | Providers |
|---|---|
| **Anthropic** | Claude, with an API key |
| **ChatGPT subscription** | The models in your plan: choose **Connect ChatGPT** and sign in on OpenAI's page, with no API key |
| **API-key services** | OpenAI, OpenCode Console, OpenCode Go, OpenRouter, Google Gemini, Groq, DeepSeek, Mistral, xAI (Grok), Together AI, Fireworks, Cerebras |
| **On your computer** | Ollama and LM Studio, with no key |
| **Anything else** | Any server that speaks OpenAI chat completions |

- **Keys:** each service has its own key. A key is sent only to the service it was saved for, and only over https unless that service runs on your machine.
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

## The vision

Beyond a meeting assistant. Beyond a chatbot.

OpenDual brings the autonomy of personal AI agents like OpenManus, OpenClaw and Hermes together with interactive meeting experiences, in one open-source digital counterpart. Your Dual already joins calls, answers in them and writes the notes. Next on the way:

- **Proactive in the call:** it speaks up when it has something the discussion needs, not only when asked.
- **Intelligent follow-ups:** it acts on the next steps you approve, straight from its notes.

## Development

```sh
pnpm test            # unit and integration tests
pnpm lint            # code style
pnpm typecheck       # types, including the mobile app
pnpm eval            # scripted evaluation scenarios, report in eval-report.md
pnpm desktop:smoke   # end-to-end check of the desktop app
```

[docs/architecture.md](docs/architecture.md) explains how the parts fit together. OpenDual is in beta and built in public: report a problem in [Issues](https://github.com/Gatt101/OpenDual/issues), and ⭐ star the repository to follow along.

## License

[Apache-2.0](LICENSE). The app and provider logos belong to their owners, who do not endorse OpenDual; see [their sources and rules](apps/desktop/src/renderer/logos/README.md).
