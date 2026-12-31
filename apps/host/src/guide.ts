// OpenDual's feature guide: the one text behind the opendual_help tool and docs/guide.md, which a test writes from it.
// Describe only what works today, with the names the app shows.

export const topicIds = ["models", "apps", "meetings", "automations", "bots", "files", "views", "web", "browser", "memory", "phone", "devices", "server", "tools", "spending", "privacy", "problems", "limits"] as const;

export const guide: readonly { id: (typeof topicIds)[number]; title: string; text: string }[] = [
  { id: "models", title: "Choose a model", text: `1. Open **Settings → Model**, or choose **+** beside the models in a chat, and pick a provider.
2. For a ChatGPT subscription, choose **Connect ChatGPT** and sign in on OpenAI's page. It needs OpenAI's Codex app. For other services, paste an API key. Ollama and LM Studio run on this computer and need no key.
3. Pick a model from the list and save.

A Claude subscription can't be used; Claude needs an API key. Each bot can have its own model, and one chat can use a different one.` },
  { id: "apps", title: "Connect Gmail, Calendar and other apps", text: `The quickest way is to ask in a chat, for example "connect Outlook". Your Dual answers with a card: choose **Connect**, sign in on the page that opens in your browser, then turn the app on for that bot if the card asks.

You can also do it in Settings:

1. Open **Settings → Apps**. The first time, paste a Composio API key; the page links to where you get one for free.
2. Search for the app at the top, or pick a kind such as **Files and docs**, click it, then sign in on the page that opens in your browser.
3. Click the connected app and turn it on for each bot that should use it. No bot gets it by itself. You can also do this in a bot's **Abilities**.

To use more than one account of an app, such as a work and a personal Gmail, click the connected app, choose **Add account** and give it a name. Each bot can use one or both.

If an account stops working, click the app and choose **Sign in again**. The bots and automations that used it keep it. Apps you connected inside ChatGPT are not used here.` },
  { id: "meetings", title: "Join meetings", text: `Your Dual can take part in Google Meet and Zoom calls through [OpenMeet](https://github.com/Chirag363/OpenMeet), a free program you run yourself. To set it up:

1. In OpenMeet, open **Agents** and add your Dual. It shows an address and a token.
2. Here, open **Settings → MCP servers**, click **OpenMeet** and paste both.

Then ask your Dual, for example "join https://meet.google.com/abc-defg-hij, it's the budget review". Or start the call in OpenMeet and bring your Dual in from the call's page there. Someone in the call may have to let the bot in. People ask your Dual something by saying its name.

Each call gets its own chat here, with every question and answer, and your Dual's notes when the call ends.

You choose in OpenMeet how much it may do. With **Ask me before speaking**, each reply waits for your yes on the call's page. With **Act on its own**, it answers by itself and can send the bot into a call, but what it looked up in your apps, files or memory still waits for your yes there. When someone in the call asks for work that changes or sends something, your Dual asks you here first.

Only your Dual speaks in the call. When someone asks for longer work, it gives that to the bot whose job it is and goes on listening. The bot works in a chat of its own, asks you there before it changes or sends anything, and your Dual tells the call what came of it. In the call, people can ask how it is going, change it or stop it. OpenMeet lists the work too, and it goes on after the call.

Keep OpenDual open during the call, or run it on a server.` },
  { id: "automations", title: "Automations and reminders", text: `Ask in a chat, for example "every weekday at 8, summarize my new email", or open **Automations** in the sidebar and choose **New automation**. There you can also edit, pause, run or delete one, and see reminders.

Choosing **Run now** on a paused automation also turns it back on. Automations can also start from new Gmail messages or upcoming Google Calendar meetings; those only write a draft in the chat.

**Hear about email that matters.** Connect Gmail, then open a bot's **Abilities** and look under **Proactive**. **Tell me** pops up a sentence when a new email needs you. **Prepare** also drafts the reply, and asks before it sends anything. In **What matters to you?**, say what you want to hear about, for example "customers, and anything with a deadline today". **Not important** on a pop-up stops that bot telling you about that sender; undo it in the same place. Each bot looks every five minutes and pops up at most 10 times a day. The rest is in the **Inbox**, under **For you**.

You see these in the desktop app, in the phone app, and in a browser while OpenDual is open in a tab. Allow notifications in **Settings → Appearance** in the browser, and in the phone app's settings. Phone notifications can come several minutes late, because Android decides when the app may look. While a bot is proactive or an automation is on, closing the window keeps OpenDual running; choose **Quit** from its icon by the clock to stop it. Nothing is checked while the computer sleeps, so use a server to hear about email at any hour.

To hear about a change on a web page, ask for that: "tell me when this price goes under ₹50,000", with the address. OpenDual checks the page every hour, or as often as every 15 minutes, and writes in the chat only when what you asked about changes. While the page stays the same, a check uses no tokens. It works on pages anyone can open, and on pages that bot's browser is signed in to. If a page can't be read, the automation says why, and after five tries in a row the bot tells you.

Automations run while the OpenDual host is running. On desktop, keep the app open. On a VPS, the service keeps running when your own computer is off. Missed times run once, together, when the host returns.

When a bot needs your approval or finishes its work while you are in another app, the desktop app shows a notification on your computer. Click it to open that chat. This works while OpenDual is running, and your computer has to allow notifications from OpenDual. To mute them for part of the day, turn on **Quiet hours** in **Settings → Appearance**; what you missed is in the **Inbox**.

For an always-on installation, see [Run OpenDual on a server](docker-install.md), or [Install OpenDual on a VPS](vps-install.md) without Docker on Ubuntu 24.04 x86-64. Pair a phone over Tailscale. On a server with Docker, bots can also run programs there, such as ffmpeg to make a video.` },
  { id: "bots", title: "Your Dual, areas and bots", text: `Your Dual is you at work: what you do, what good work means to you, what it must never do, and how it should talk. Your work is split into areas, such as Coding or Planning, and each area holds bots that do one job each. Every bot follows your Dual, and has its own chats and memory.

To change your Dual or its areas, choose the button beside **Your Dual** in the sidebar. Each bot follows the change from its next message. If you used OpenDual before there were areas, choose **Set up** when it offers; the bots and chats you have stay as they are, and you can move a bot into an area from its edit page.

To add a bot, choose **Add a bot** in the sidebar, pick a job and choose what it may use. A bot that works with files, or whose job you describe yourself, starts able to read and save in your project folder; switch that off if you like. Everything else is off until you turn it on.

Or ask your Dual in a chat, for example "make me a bot that tracks my invoices". It shows a card where you can change the name and role and turn on each access; everything is off until you do. Automations it suggests are created paused. Approving the card from your phone creates it with no access.

Give any bot a bigger task and it can share it out. For "book me a train to Pune within my budget", one bot can look up trains while your invoice bot checks what is left to spend, and the bot you asked goes on with both answers. A card in the chat shows who does what; choose a part to open the chat it is done in. Each bot uses only what you turned on for it, and hands back only its answer. In a part, reading and web lookups run without asking, while saving, sending, changing or paying asks you first, even if that bot does so on its own in your other chats. Choose **Allow all for this session** on such a question and everything in that chat runs without asking, also sending, deleting and paying through an app. It ends after 24 hours, or when you press **Stop** while the bot works there, change the bot, or restart OpenDual. Sign-ins, browser purchases and promises still ask. The chat a part is done in keeps asking when you write there too. Bots don't use their browser for a part. Stopping the first bot stops the rest.

Open its panel to change its name, area and job, its **Abilities**, its model or its daily token limit, or to pause or archive it.

To find an earlier chat, type a word that was said in it, or its title, in **Search chats** in the sidebar, or press Ctrl+K (Cmd+K on a Mac). It looks through the chats of all your bots, archived ones too, on your computer but not yet on the phone.` },
  { id: "files", title: "Project folder", text: `Choose the one folder OpenDual's file tools work in under **Settings → Project folder**. Until you choose one, files go in OpenDual's own folder.

After you change it, bots have no file access until you turn it on again in their **Abilities**. Nothing in the old folder is moved or deleted.

Ask for a file by what is in it, for example "find where the refund rule is written". Bots can search the folder, read long files in parts, and change a few lines without rewriting the rest. Hidden files, installed packages and build folders are left out of a search.

Bots read PDF, Word, Excel and PowerPoint files too, in the folder, in a message you attach them to on your computer, on the web, and in what their browser downloads. They read the text, not the pictures, so a scanned PDF can't be read yet. A bot can look at a PNG, JPEG or WebP picture in the folder, if its model can see pictures.

Attach a ZIP and OpenDual unpacks all of it in your project folder, under **Attachments**, so a bot can use what is in it, such as pictures and fonts. When a bot makes a file for you, it links the file in the chat. In a browser, or from a server, the link downloads it. On your own computer, it shows the file in its folder.

On a server, bots can also keep long work going after they reply, such as rendering a video, and tell you in the chat when it ends. A bot can try out a site it builds, and you can use that site in the bot's **Computer** tab. If a change goes wrong, ask the bot to undo it: OpenDual keeps the project as it was before the latest requests that changed it.

Ask for a document and a bot makes a real one, for example "write the offer letter as a Word file" or "put these numbers in an Excel sheet with a total". PDF files need Brave, Chrome or Edge on the computer. A bot can replace a document it made itself. It never replaces one that you made or changed; it saves its own under a new name.` },
  { id: "views", title: "See less, or everything", text: `The desktop app, and OpenDual in a browser, can show less. Choose in **Settings → View**; setup asks a new user the same.

- **Easy:** your Dual and its chats. Replies show only the answer.
- **Standard:** adds the Inbox, automations, search, the bot panel, and one line on what was done for each reply.
- **Advanced:** adds your other bots and their areas, every step and **Replay**, the model of each chat, usage, servers, MCP servers and status.

It changes only what this device shows. Your bots can do the same in each view, and hidden bots and automations keep working. A bot that needs you appears in the sidebar until you answer. If this guide names a button you can't find, change the view; **Search** in Settings finds every setting in any view. The phone app always shows everything.` },
  { id: "web", title: "Search the web", text: `Your Dual can search the web and open pages. To let a bot do it, open its panel, go to **Abilities** and turn on **Web**.

Searches use the search built into your model's provider, so there is nothing to set up. It works with Claude, with OpenAI and with a ChatGPT subscription. With an API key the provider charges for each search on top of the tokens; with ChatGPT it counts toward your plan. Models from other services and models on this computer can't search; they can still open a page you give them.

To compare many things, ask for a table: "find the head office, size and prices of these 20 companies". Your Dual sends out helpers that work side by side, up to 20 things at a time, and gives you one table with links to the pages it used. It takes a few minutes and a few searches for each thing.

Only the question is sent for a search, not your chat.` },
  { id: "browser", title: "Your bots' browser", text: `Your Dual has a private browser of its own for sites that need clicking, forms or a sign-in. It uses the Brave, Chrome or Edge already on this computer, in the background: your mouse, your tabs and your own sign-ins are not touched. A server set up with Docker comes with a browser. Any other server needs one of those, or Chromium.

Open a bot's panel and choose **Computer** to watch it. There you can:

- Choose **Take control** to use the browser yourself, and **Hand back** when you are done. The bot waits meanwhile, and gets control back after 10 minutes without you.
- Choose **Teach a task**, do the task once yourself, and choose **Done**. OpenDual writes down what you clicked, chose and typed, never passwords or codes. Check the steps, give the task a name and a time, and the bot repeats it. **Try it now** runs it once right away. Dragging and scrolling are not written down, so add those in words.
- Choose when to use it: **Auto** uses connected apps first, **Browser** uses it for any website, **Off** turns it off. It is on for your Dual and off for your other bots until you turn it on.
- Sign out of a site, see what it downloaded, or choose **Clear browser data**.

To check what a bot did there, choose **Replay** next to its steps in the chat. It shows a picture of the page after each click and entry, with the time, and one from right before anything you said yes to. Pages with a password, code or card number in them get no picture. OpenDual keeps the last 20 tasks of each bot on this computer, and **Clear browser data** deletes them.

When a site needs a sign-in, a code or a card number, the bot shows a card. Choose **Open browser**, do it yourself, then choose **Done**. The bot never sees passwords, and stays signed in for next time.

It asks before it presses a button that buys, sends, posts, deletes or agrees to something. It recognizes those buttons by their words, so check on it when the stakes are high. It works only in tasks you start or schedule, not in ones started by an email or a meeting. It can't reach other devices on your network. Some sites refuse browsers like this one, it can't upload files yet, and the live view is not in the phone app.` },
  { id: "memory", title: "Memory and notes about you", text: `Tell your Dual to remember something, or to forget it. **Settings → Memory** lists saved facts; there you can share one with your other bots or forget it. Each bot otherwise has its own memory.

**Settings → About you** holds your name, time zone and the notes every Dual follows.` },
  { id: "phone", title: "Use your phone", text: `There is an Android app for 64-bit phones. On the phone, open [Releases](https://github.com/Gatt101/OpenDual/releases), download the file that ends in \`-android.apk\`, open it, and allow installing from that source when Android asks. A newer version installs over the old one.

1. Open **Settings → Phone** and let a paired phone reach OpenDual.
2. Choose **Pair a phone** and scan the code with the OpenDual app. The code works once, for a short time.

The phone and this computer must be on the same network, and OpenDual must be open here. While this computer is using a server, what you see and change is the server's: its chats, bots, memory, keys, apps, MCP servers, project folder and phones. This computer keeps its own, and keeps running. A phone reaches a server over Tailscale, so install Tailscale on both first.

One phone can hold several computers and servers. Tap the name under **OpenDual** at the top of the chats to switch, or to add another; **Settings** in the phone app lists them too.

On the phone you can:

- **Chats:** talk to any bot, attach files and pictures, answer approvals, and choose the AI model for one chat.
- **Bots:** tap a bot's card to see what it handles and may use, what it remembers and what it did. You can rename, pause or archive it there. **Add a bot** makes a new one or brings back an archived one.
- **Inbox:** see what waits for you, what is in progress and what finished.
- **Automations:** make, change, pause, run and delete them. One made in this list only drafts in its chat. One you change, or one a bot sets up when you ask it to in a chat, can use whatever that bot may use.
- **Settings:** write the notes every bot reads.

Some things stay on your computer: turning on files, apps, the web or the browser for a bot, sharing a fact between bots, daily limits, setting up apps for the first time, and keys. When a bot offers to connect an app in a chat, choose **Connect** on its card and sign in on the phone. Letting any bot but your Dual use it is still done on the computer. The phone notifies you when a bot needs you or finishes. It checks every few minutes, and less often while it sleeps or saves battery, so a notification can come late. **Settings → Notifications** on the phone turns them on or off.` },
  { id: "devices", title: "Use another computer", text: `Your other computers can show the OpenDual on this one in a browser such as Chrome, with the same chats and bots.

1. Install Tailscale on both computers and sign in with the same account.
2. On this computer, open **Settings → Other devices** and turn it on. The first time, Tailscale may ask you to allow it on its page.
3. Choose **Add a computer**. On the other one, open the address shown and enter the code. The code works once, for up to 10 minutes, while the page with it is open.

Only devices in your Tailscale network can open the address. Tailscale gets a security certificate for it, so this computer's Tailscale name appears in a public list. This computer must stay on with OpenDual open. A signed-in browser can do what you can, except choose the project folder, connect ChatGPT, add an MCP server that is a command, or open files on this computer. It is signed out after 30 days without use. **Sign out**, next to its name in the same place, ends it at once.` },
  { id: "server", title: "Use a server", text: `**Settings → Server** adds an OpenDual that runs on your own server. OpenDual must already be installed there. One command does that and asks a few questions, see [Run OpenDual on a server](docker-install.md). Enter its SSH address, and its port under **Port and token** if it is not 22, then choose how to sign in:

- **My SSH setup** uses the keys and names already set up for SSH on this computer.
- **A key file** uses a private key you choose. A key with a passphrase must be loaded into ssh-agent.
- **A new key** makes a key on this computer and shows the command to run once on the server.

The first time, OpenDual shows the server's own key for you to accept. If nobody has set the server up yet, setup opens here and asks who you are, what your bots should do and which model to use. Switch between this computer and your servers at the bottom of the sidebar.

A server can also be used in a browser such as Chrome, with the same screens and without the desktop app. [Use it in your browser](docker-install.md#use-it-in-your-browser) shows how to open it. On the server, \`sudo opendual link\` makes a link that signs a browser in. It works once, for 10 minutes. Whoever has the link can act as you, so never share it. **Settings → Sign out** signs out that browser, or every one. To get a newer OpenDual on the server, press **Update** under **Settings → Updates**, or run \`sudo opendual update\` there. It copies your data first. In a browser you can't open the files your bots save, and phones are better off with the phone app.` },
  { id: "tools", title: "Tools, MCP servers and what runs on its own", text: `Tools a Dual has been given run without asking, including ones that send or change things. To limit a bot, turn abilities off in its panel. Its **Activity** tab shows what it did.

Once a bot has read something other people may have written, such as your email, an app, a web page or an MCP server's answer, it asks you in that chat before it sends or changes anything outside OpenDual, runs a command, sets up an automation or reminder, or changes its memory or notes. The text could hold instructions meant to trick it. Reading, looking things up and saving drafts in the project folder still need no question. If you trust what it read, choose to allow everything in the chat, or start a new chat. An automation that reads your mail and then sends something waits for your yes each time it runs.

Work that a new email starts is stricter, because anyone can send you one. The bot reads the email on its own, and asks you before it looks something up on the web, saves, changes or sends anything. That goes for the whole chat, also after you reply in it, since the email is still there. The chat of a meeting works the same way. To have a bot work without these questions, start a new chat. To have a bot look at new email, turn on **Proactive** in its **Abilities**.

Add more tools by asking in a chat, for example "add the Context7 MCP server", or in **Settings → MCP servers**. Search the list and click one: servers under **Ready to use** need nothing else, and the others ask for a token once. You can also add your own by its address. Adding one restarts OpenDual, which stops work in progress.` },
  { id: "spending", title: "Usage, spending and limits", text: `**Usage**, in the sidebar and at the top of Chats on the phone, shows what is left: how much of a ChatGPT plan is used and when it starts over, and the credits behind a DeepSeek key or what an OpenRouter key has spent. Other services don't let OpenDual read your credits, so it shows the tokens it used there and you check the rest on their website. The same icon in a chat shows it at once: first the service that chat uses, with what is left of each limit, or your credits and what you used today. On the computer, your other services follow below it.

On the computer the same page, **Settings → Usage**, shows the last 30 days of tokens and estimated cost, and exports them as CSV. A provider's own charge for each web search is not in the estimate; the tokens are. To cap one bot, set a **Daily token limit** in its panel. Reminders still arrive after the limit is reached.` },
  { id: "privacy", title: "Where your data is", text: `Chats, memory, notes and settings stay on this computer, and API keys are encrypted for your account. What a Dual reads to answer you goes to the model provider you chose, and app requests go through Composio.

**Settings → Status** has **Open data folder**. Updating OpenDual keeps your data, and so does uninstalling it.

You can rename a chat, save it as a file or delete it in the desktop app: point at the chat in the sidebar and choose an icon. Saving makes a Markdown file. Deleting removes everything said in the chat and the automations and reminders in it, and can't be undone. Stop work in the chat first. Facts a bot remembered from it stay in **Settings → Memory**, files it saved stay, chats other bots made for it stay, and the tokens it used still count.` },
  { id: "problems", title: "When something is wrong", text: `Open **Settings → Status**. It shows whether OpenDual, the model, connected apps and phone access are working, with **Restart**, **Test connection** and **Reconnect**. Restarting stops work in progress.

**Show instructions** there shows what your Dual is told before every chat. **Copy diagnostics** makes a report for a bug, without keys, messages or account names.` },
  { id: "limits", title: "What OpenDual can't do yet", text: `- Take voice messages in chat.
- Use a Claude subscription.` },
];
