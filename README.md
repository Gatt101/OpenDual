# OpenDual

**One human. Two presences.**

Your open-source digital counterpart.

"Building in Public" · "In Development"

## What is OpenDual?

OpenDual is an open-source personal AI agent designed to work with you, for you, and on your behalf.

Unlike traditional AI assistants that are limited to conversations, OpenDual aims to extend your presence into everyday work — from executing tasks and managing workflows to actively participating in live meetings.

## What can you expect?

- Autonomous Execution — Delegate tasks and everyday workflows to your AI.
- Live Meeting Participation — Have Dual join meetings alongside you or on your behalf, with permission.
- Real-time Interaction — Communicate with your AI during meetings, not just after them.
- Intelligent Follow-ups — Capture decisions, summarize discussions and act on approved next steps.
- Personal Context — An assistant that understands your preferences and remembers relevant context.
- Ownership & Control — Open-source, self-hostable and designed around your privacy.

## Try the Windows desktop app

With Node.js 24 or later and pnpm installed, run `pnpm install --frozen-lockfile` and `pnpm desktop` from the repository root. Open Settings to save your Anthropic API key. You can chat, approve a note write, and see the tool calls and decisions in the run timeline.

## Try the terminal demo

The demo can tell you the local time and save a note after you approve the write. It uses Claude for model responses and saves conversations, notes and run logs locally in `.opendual/`.

With Node.js 24 or later and pnpm, set `ANTHROPIC_API_KEY` in your environment and start OpenDual from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm host
```

Open a second terminal in the same directory to chat.

```sh
pnpm chat
```

Try asking “What time is it?” or “Save a note to follow up tomorrow.”

For a single-terminal demo, use `pnpm chat --direct` with `ANTHROPIC_API_KEY` set in that terminal.

## Use another model provider

In the desktop app, open **Settings** and pick a provider:

- **Anthropic (Claude)**, with an API key.
- **Codex (your ChatGPT plan)**: runs your own Codex, signed in with ChatGPT, with no API key. See below.
- **API-key services:** OpenAI, OpenRouter, Google Gemini, Groq, DeepSeek, Mistral, xAI (Grok), Together AI, Fireworks and Cerebras.
- **On your own computer:** Ollama and LM Studio, which need no key.
- **Other:** any other server that speaks OpenAI chat completions.

OpenAI itself is called through its current Responses API, which newer models need for tools; every other server uses chat completions.

Each server keeps its own saved key. A key is sent only to the server it was saved for, and only over https unless that server is on your machine. The Model list shows the models the provider offers; for Codex, the models your ChatGPT plan offers.

For the host and the terminal demo, set these variables before starting:

```sh
OPENDUAL_PROVIDER=openai-compatible
OPENDUAL_BASE_URL=http://localhost:11434/v1   # Ollama; leave unset for OpenAI
OPENDUAL_MODEL=llama3.2
OPENAI_API_KEY=...                            # not needed for local servers
```

Settings saved in the app take precedence over these variables. `OPENAI_API_KEY` from the environment goes only to `OPENDUAL_BASE_URL`, or to OpenAI when that is unset.

### Codex (ChatGPT plan)

Choosing **Codex** hands each message to your own installed Codex: the Codex app, or the `codex` CLI on your PATH (`OPENDUAL_CODEX_PATH` overrides). Codex uses its own ChatGPT sign-in, so sign in with Codex first. OpenDual never sees that sign-in, and API keys are kept out of Codex's environment.

- **Tools:** Codex runs its own tools inside its own sandbox, so OpenDual's approval policy does not apply inside a Codex run.
- **Workspace access:** starts read-only. Use **Allow workspace edits** above the chat box for workspace-scoped writes, and **Open workspace** to find the files. You can configure the workspace path in `tools.json`.
- **Reminders and follow-ups:** reminders are delivered as plain messages. Follow-up drafts need an API-key provider.

Claude Pro and Max subscriptions are not supported: Anthropic does not allow other apps to sign in with Claude.ai accounts.

## The Vision

Beyond a meeting assistant. Beyond a chatbot.

OpenDual brings the autonomy of personal AI agents like OpenManus, OpenClaw and Hermes together with interactive meeting experiences like Claude Meetings — in one open-source digital counterpart.

## Status

OpenDual is currently in early development and is being built in public. The capabilities above describe the intended product experience.

⭐ Star the repository to follow the journey.
