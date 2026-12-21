# OpenDual guide

How to use OpenDual, in the same words your Dual reads when you ask it.

## Choose a model

1. Open **Settings → Model** and pick a provider.
2. For a ChatGPT subscription, choose **Connect ChatGPT** and sign in on OpenAI's page. It needs OpenAI's Codex app. For other services, paste an API key. Ollama and LM Studio run on this computer and need no key.
3. Pick a model from the list and save.

A Claude subscription can't be used; Claude needs an API key. Each counterpart can have its own model, and one chat can use a different one.

## Connect Gmail, Calendar and other apps

1. Open **Settings → Apps**. The first time, paste a Composio API key; the page links to where you get one for free.
2. Find the app and choose **Connect**, then sign in on the page that opens in your browser.
3. To let a counterpart use the account, open its panel, go to **Abilities** and turn the account on, as read only or read and write.

If an account stops working, choose **Reconnect** in **Settings → Status**. Apps you connected inside ChatGPT are not used here.

## Automations and reminders

Ask in a chat, for example "every weekday at 8, summarize my new email", or open **Automations** in the sidebar and choose **New automation**. There you can also edit, pause, run or delete one, and see reminders.

Choosing **Run now** on a paused automation also turns it back on. Automations can also start from new Gmail messages or upcoming Google Calendar meetings; those only write a draft in the chat.

Automations run while the OpenDual host is running. On desktop, keep the app open. On a VPS, the service keeps running when your own computer is off. Missed times run once, together, when the host returns.

For an always-on installation, see [Install OpenDual on a VPS](vps-install.md). Open chats over SSH and pair a phone over Tailscale or an SSH tunnel. The VPS install supports Ubuntu 24.04 x86-64, and its shell tool is disabled.

## Counterparts

A counterpart is another Dual with its own role, chats and memory. Choose **+** beside **Counterparts** in the sidebar, pick a role and choose what it may use. It can only use what you grant it.

Or ask your Dual in a chat, for example "make me a Dual that tracks my invoices". It shows a card where you can change the name and role and turn on each access; everything is off until you do. Automations it suggests are created paused. Approving the card from your phone creates it with no access.

Open its panel to change its name and personality, its **Abilities**, its model or its daily token limit, or to pause or archive it.

## Project folder

Choose the one folder OpenDual's file tools work in under **Settings → Project folder**. Until you choose one, files go in OpenDual's own folder.

After you change it, counterparts have no file access until you turn it on again in their **Abilities**. Nothing in the old folder is moved or deleted.

## Memory and notes about you

Tell your Dual to remember something, or to forget it. **Settings → Memory** lists saved facts; there you can share one with other counterparts or forget it. Each counterpart otherwise has its own memory.

**Settings → About you** holds your name, time zone and the notes every Dual follows.

## Use your phone

There is an Android app. It is run from source for now.

1. Open **Settings → Phone** and let a paired phone reach OpenDual.
2. Choose **Pair a phone** and scan the code with the OpenDual app. The code works once, for a short time.

The phone and this computer must be on the same network, and OpenDual must be open here. While this computer is using a server, what you see and change is the server's: its chats, counterparts, memory, keys, apps, MCP servers, project folder and phones. This computer keeps its own, and keeps running. A phone reaches a server over Tailscale, so install Tailscale on both first.

## Tools, MCP servers and what runs on its own

Tools a Dual has been given run without asking, including ones that send or change things. To limit a counterpart, turn abilities off in its panel. Its **Activity** tab shows what it did.

Add more tools in **Settings → MCP servers**. Adding one restarts the local host, which stops work in progress.

## Spending and limits

**Settings → Spending** shows the last 30 days of tokens and estimated cost, and exports them as CSV. To cap one counterpart, set a **Daily token limit** in its panel. Reminders still arrive after the limit is reached.

## Where your data is

Chats, memory, notes and settings stay on this computer, and API keys are encrypted for your account. What a Dual reads to answer you goes to the model provider you chose, and app requests go through Composio.

**Settings → Status** has **Open data folder**. Updating OpenDual keeps your data, and so does uninstalling it.

## When something is wrong

Open **Settings → Status**. It shows the local host, the model, connected apps and phone access, with **Test connection**, **Reconnect** and **Restart host**. Restarting stops work in progress.

**Show instructions** there shows what your Dual is told before every chat. **Copy diagnostics** makes a report for a bug, without keys, messages or account names.

## What OpenDual can't do yet

- Take file attachments, images or voice in the desktop chat.
- Join meetings.
- Use a Claude subscription.
