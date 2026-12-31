# Run OpenDual on a server

This puts OpenDual on your own Linux server (a VPS or a computer at home), so your Dual, its bots and automations keep running when your own computer is off. You can then use it in any browser, in the desktop app, on your phone or in the terminal.

**OpenDual is in beta.** There is no full release yet, so the installer chooses the newest beta.

You need a Linux server, x86-64 or ARM, that you can reach over SSH, with 2 GB of memory or more and 8 GB of free disk space. Give it 4 GB of memory if your bots will make videos. 1 GB is enough if they use neither their browser nor programs.

## Install

On the server, run:

```sh
curl -fsSL https://raw.githubusercontent.com/Gatt101/OpenDual/main/deploy/install.sh | sudo sh
```

It checks the server first, and offers to install Docker if it is missing. Then it asks two things:

1. **Where you will open OpenDual.** See [the three choices](#where-you-open-it).
2. **Who you are.** Your name, your city or country, what you do, which model your Dual should think with, and whether it should work with your Gmail and other apps. You can use a ChatGPT plan or an API key, and it tries the model before it saves it. Press Enter to skip the apps. Choosing a model can wait too.

At the end you get a link that signs your browser in. If something is missing or a port is taken, it says what to do. Fix that and run the same command again: it goes on where it stopped, and never removes your data.

You can [read the script](../deploy/install.sh) before you run it. It asks before it installs Docker, opens anything to the internet or changes a firewall.

### Where you open it

| Choice | What you need | Who can reach the page |
|---|---|---|
| **In any browser** (`--link`) | A public IPv4 address, with ports 80 and 443 open | Anyone who finds the address sees a sign-in page. Only a code made on this server gets in. |
| **With Tailscale** (`--tailscale`) | Tailscale on the server and on your devices | Only your own devices |
| **Privately** (`--private`) | The desktop app, or SSH | Only you, through SSH |

The first choice needs no domain name and no other account. The server gets a security certificate for its own address from Let's Encrypt, so the page opens at an address such as `https://203.0.113.7` without a warning. The certificate is renewed every few days by itself. If you have a domain name that points to the server, add `--address dual.example.com`.

To change your choice later, run the command again with one of the options, such as `| sudo sh -s -- --tailscale`.

### Install without questions

For a script or another agent. The key is read from standard input, so it is not part of the command:

```sh
curl -fsSL https://raw.githubusercontent.com/Gatt101/OpenDual/main/deploy/install.sh | sudo sh -s -- --private --yes
sudo docker compose -p opendual exec -T host opendual setup --service anthropic --model MODEL < key.txt
```

- With a key, leave out `--model` to see the models you can use.
- For a ChatGPT plan, use `--service codex` without a key or a model. It prints a page and a code for you to enter there, and waits.
- Add `--name "Ana" --time-zone Europe/London` so reminders use your time from the start. Otherwise the app asks.
- `sudo opendual setup --help` lists every service. If a key or model does not work, the command ends with an error and saves neither.

Whatever you give an agent, it can read. Delete `key.txt` afterwards.

## Commands on the server

| Command | What it does |
|---|---|
| `sudo opendual` | Talks to your Dual in the terminal |
| `sudo opendual link` | Makes a link that signs a browser in, once |
| `sudo opendual browsers` | Lists the browsers that are signed in |
| `sudo opendual sign-out all` | Signs them all out, or one of them by its ID |
| `sudo opendual setup` | Asks the setup questions again |
| `sudo opendual update` | Gets the newest version, after a copy of your data |
| `sudo opendual backup` | Copies your data |
| `sudo opendual status` | Shows what is running |
| `sudo opendual logs` | Shows what happened |
| `sudo opendual stop`, `start` | Stops OpenDual, or starts it again |
| `sudo opendual uninstall` | Removes OpenDual and keeps your data |

## Use it in your browser

Run `sudo opendual link` on the server and open the link. It works once, for 10 minutes. That browser then stays signed in until you sign out under **Settings → Sign out**, or don't use it for 30 days.

Whoever is signed in is you: they can read your chats, answer approvals and change settings. Don't share a link or a code. Use a server where nobody else has a login, and don't serve another app under a path of the same address: that app's pages could act as you.

If you chose to open it privately, run this on your own computer first. The address is then `http://opendual.localhost:45434`, for as long as the command runs. It works in Chrome, Edge and Firefox. Keep fewer than six tabs of it open, or they wait for each other:

```sh
ssh -N -L 45434:localhost:45434 you@your-server
```

A few things still need the desktop app, such as switching between several servers.

## Use it in the desktop app

Open **Settings → Server**, enter the server's SSH address and choose **Connect**. If you have not answered the setup questions on the server, the app asks them.

The app reads the server's access token over SSH with `sudo`. If `sudo` asks for a password on your server, run `sudo cat /var/lib/opendual/host/host-token` there then open **Port and token** in the app and paste the result under **Host token**.

From then on, Settings changes the server while the app is using it: its model, keys, apps, MCP servers, project folder and phones.

## Your phone

Install Tailscale on the server itself (not in Docker) and on your phone, and sign in to the same account on both. Then turn on phone access in the desktop app while it is using the server, and scan the code.

## What is open to the internet

**If you chose to open it in any browser**, ports 80 and 443. Behind them is only the page in your browser, over HTTPS. It shows a sign-in page until you enter a code from the server. A code has 60 random bits, works once and lasts 10 minutes, and wrong ones are refused. The server's address can be found by others, and it appears in the public list of certificates. If only your own devices should be able to open the page, use Tailscale.

**Otherwise nothing.** OpenDual listens on the server's own `127.0.0.1` and, once you turn on phone access, on its Tailscale address.

Never open ports 45432, 45433 or 45434 in a firewall. Nothing needs them from outside: the desktop app connects through SSH, and phones through Tailscale.

OpenDual's services run without root rights and can write only to the folders below. A short start-up step runs as root to hand them those folders. The web server for ports 80 and 443 is [Caddy](https://caddyserver.com), in a container of its own that can only read its settings and keep its certificates. `seccomp.json` is Docker's own list of what a container may ask of the system, plus what your bots' browser needs to keep each web page in a sandbox.

## Programs your bots run

Bots with file access can run programs on your server: ffmpeg, Python, Node.js, Chromium and anything they install. So a bot can render a video or convert files by itself, then link the finished file in the chat for you to download.

These programs run in a container of their own, named `commands`. It has your project folders in `/srv/opendual` and nothing else: not your keys, chats or settings. It can't reach your private network, or anything that listens only on the server itself. A program gets no internet unless the bot asks for it. After a bot has read an email or a web page in a chat, it needs your approval there before it runs a program with internet.

A program can go on for up to 12 hours after the bot's reply, and the bot tells you when it ends. Restarting OpenDual ends it. A site that a bot serves there opens only in that bot's own browser, which you can use in its Computer tab. Nothing is published on your server.

Before a request first changes a project folder, OpenDual keeps a copy of it, so you can ask the bot to undo. It keeps up to 20 copies and 2 GB, stores each file once, and always leaves 1 GB of the disk free. Files over 200 MB and installed packages, such as `node_modules`, are not kept. A file you delete stays in these copies until newer ones replace them. To remove them all, delete `/var/lib/opendual/project-history`.

Everything in `/srv/opendual` is open to every program, whichever bot runs it, so don't keep passwords there. To turn programs off, delete the `commands` part and the `OPENDUAL_COMMANDS_SOCKET` line of the `host` part from `/opt/opendual/compose.yaml`, then run `sudo docker compose up -d --remove-orphans` in that folder. An update puts them back.

## Where your data is

| Folder on the server | What it holds |
|---|---|
| `/var/lib/opendual` | Chats, memory, settings, keys, the ChatGPT sign-in, paired phones and signed-in browsers |
| `/srv/opendual` | The project folders your bots work in |
| `/opt/opendual` | What starts OpenDual, and your choices in the file `.env` |
| `/var/backups/opendual` | The last three copies of your data |

Keys are kept there unencrypted, in files only root and OpenDual can read. OpenDual runs as account number 10001. If you copy a project into `/srv/opendual` yourself, hand it over so your bots can save in it:

```sh
sudo chown -R 10001:10001 /srv/opendual/my-project
```

## Update

```sh
sudo opendual update
```

Or press **Update** under **Settings → Updates**, in the browser or in the desktop app while it is using the server. OpenDual is away for a few minutes and comes back by itself.

Both do the same. They copy your data to `/var/backups/opendual`, then get the newest full release, or the newest beta while there is no full release. For one version, add it: `sudo opendual update --version v0.1.0-beta.3`.

The button cannot control your server. It leaves a note, and a small service on the server itself (`opendual-update.path`) runs the command above. It needs systemd, which most servers have. Without it, Settings shows the command instead.

An update replaces `compose.yaml`. If yours was different, the old one is kept beside it as `compose.yaml.old`. Changes you make in `compose.override.yaml` stay.

## Back up and restore

`sudo opendual backup` stops OpenDual for a moment and copies your chats, memory, settings and keys to `/var/backups/opendual`. It keeps the last three copies. The copy contains your keys, so keep it private. Your project folders are not in it. To copy those too:

```sh
sudo sh -c 'umask 077; tar -C / -czf opendual-projects.tar.gz srv/opendual'
```

To restore a copy, move the current folder aside and unpack it:

```sh
sudo opendual stop
sudo mv /var/lib/opendual /var/lib/opendual.old
sudo tar -C / -xzf /var/backups/opendual/THE-COPY.tar.gz
sudo opendual start
```

If you are going back after an update, install the older version with `--version` first. An older version may not open data that a newer one has changed, so restore the copy from before the update.

## If something is wrong

- **The link does not open, or gets no certificate:** a firewall is usually closed. Open TCP ports 80 and 443 for this server on your provider's website, then run `sudo opendual link`. `sudo opendual logs link` shows what the certificate service said.
- **See what happened:** `sudo opendual logs`.
- **"Already in use by something else":** one of the folders above holds files that this install did not make, for example from the [install without Docker](vps-install.md). OpenDual changes nothing in that case. Use one kind of install on a server.
- **You installed OpenDual by hand before, in a folder of your own:** run the install command. It takes over your settings and data, and you can delete the old folder.
- **Remove OpenDual:** `sudo opendual uninstall`. Your data stays until you delete the folders above.

## Start it by hand

The installer only puts files in place, so you can also do that yourself. In a new folder, with Docker 25 or newer:

```sh
echo OPENDUAL_IMAGE=ghcr.io/gatt101/opendual:v0.1.0-beta.3 > .env
curl -fsSLO https://raw.githubusercontent.com/Gatt101/OpenDual/main/deploy/docker/compose.yaml
curl -fsSLO https://raw.githubusercontent.com/Gatt101/OpenDual/main/deploy/docker/seccomp.json
sudo docker compose up -d
sudo docker compose exec host opendual setup
sudo docker compose exec web opendual-web link
```

[Releases](https://github.com/Gatt101/OpenDual/releases) lists newer versions.

## Build the image yourself

From a checkout of this repository:

```sh
sudo DOCKER_BUILDKIT=1 docker build -f deploy/docker/Dockerfile -t opendual:local .
cd deploy/docker
echo OPENDUAL_IMAGE=opendual:local > .env
sudo docker compose up -d
```
