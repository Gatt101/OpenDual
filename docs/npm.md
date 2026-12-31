# OpenDual with npm

```bash
npx opendual
```

This runs OpenDual on your own computer, without the desktop app. It asks a few questions the first time, then opens in your browser. You need [Node.js](https://nodejs.org) 24 or newer.

The first time, it asks for your name, where you are, what you do, and which model your Dual should think with. You can use a ChatGPT plan, or an API key from Anthropic, OpenAI, Google, OpenRouter and others. Choosing a model can wait.

OpenDual runs while that terminal is open. Only your own computer can reach it. Type `link` there for a new sign-in link, or `quit` to stop.

| Command | What it does |
| --- | --- |
| `npx opendual` | Starts OpenDual and opens it in your browser |
| `npx opendual chat` | Talks to your Dual in a second terminal |
| `npx opendual setup` | Asks the setup questions again, while OpenDual runs |

To update, quit and run `npx opendual@latest`.

Your chats, memory, settings and keys are in the `.opendual` folder in your home folder. The keys are saved in a file there that only your account can read. The desktop app keeps its own data, so the two do not share chats.

To use a ChatGPT plan, install [Codex](https://github.com/openai/codex) first: `npm install -g @openai/codex`.

For a Dual that stays awake when your computer is off, [put it on a server](https://github.com/Gatt101/OpenDual/blob/main/docs/docker-install.md).
