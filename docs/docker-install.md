# Run OpenDual on a server with Docker

This puts OpenDual on your own Linux server (a VPS or a computer at home), so your bots and automations keep running when your own computer is off. You start it with three commands, then set it up from the desktop app, [in your browser](#use-it-in-your-browser) or with one command on the server.

**OpenDual is in beta.** There is no full release yet, so step 1 has one extra command that chooses the beta.

You need:

- A Linux server, x86-64 or ARM, with 2 GB of memory or more and 8 GB of free disk space. Give it 4 GB of memory if your bots will make videos. 1 GB is enough if they use neither their browser nor programs.
- Docker 25 or newer, with Compose. To install it, follow [Docker's own steps](https://docs.docker.com/engine/install/) for your server.
- SSH access to the server, and the OpenDual desktop app or a browser on your computer.

## 1. Start it on the server

In a new folder, choose the beta. [Releases](https://github.com/Gatt101/OpenDual/releases) lists newer ones:

```sh
echo OPENDUAL_IMAGE=ghcr.io/gatt101/opendual:v0.1.0-beta.2 > .env
```

Then download two files and start it:

```sh
curl -fsSLO https://raw.githubusercontent.com/Gatt101/OpenDual/main/deploy/docker/compose.yaml
curl -fsSLO https://raw.githubusercontent.com/Gatt101/OpenDual/main/deploy/docker/seccomp.json
sudo docker compose up -d
```

Keep both files together: the commands below run in the folder they are in. To check that OpenDual is running, use `sudo docker compose ps`. `host`, `phone` and `web` should all say `healthy`.

## 2. Set it up from the desktop app

1. Open **Settings → Server**, enter the server's SSH address and choose **Connect**.
2. Setup opens for the server. It asks who you are, what you do, which bots you want and which model to use. For a ChatGPT plan, it shows a code to enter on OpenAI's page.

The app reads the server's access token over SSH with `sudo`. If `sudo` asks for a password on your server, run `sudo cat /var/lib/opendual/host/host-token` there then open **Port and token** in the app and paste the result under **Host token**.

From then on, Settings changes the server while the app is using it: its model, keys, apps, MCP servers, project folder and phones.

### Or choose the model on the server

```sh
sudo docker compose exec host opendual setup
```

It asks one thing: what OpenDual should think with. Choose your ChatGPT plan, an API key, or to decide later. It tries a key and its model before it saves them. You can then [chat in the terminal](#chat-in-a-terminal). When you connect the desktop app, it asks your name and helps you choose your bots.

### Let a script or another agent install it

After step 1, give the answers as options. The key is read from standard input, so it is not part of the command:

```sh
sudo docker compose exec -T host opendual setup --service anthropic --model MODEL < key.txt
```

- With a key, leave out `--model` to see the models you can use.
- For a ChatGPT plan, use `--service codex` without a key or a model. It prints a page and a code for you to enter there, and waits.
- Add `--name "Ana" --time-zone Europe/London` so reminders use your time from the start. Otherwise the desktop app asks.
- `opendual setup --help` lists every service. If a key or model does not work, the command ends with an error and saves neither.

Whatever you give an agent, it can read. Delete `key.txt` afterwards.

## Use it in your browser

You can use OpenDual from Chrome on any computer of yours, without the desktop app. It shows the same screens.

**1. Choose how your browser reaches the server.** With Tailscale, only your own devices can open the address:

1. Install Tailscale on the server itself (not in Docker) and on your computer, and sign in to the same account on both.
2. On the server, run `sudo tailscale serve --bg 45434`. The first time, it may ask you to turn on HTTPS for your account. It then prints your address, such as `https://my-server.tail1234.ts.net`.

Without Tailscale, run this on your computer instead. The address is then `http://opendual.localhost:45434`, for as long as the command runs. It works in Chrome, Edge and Firefox. Keep fewer than six tabs of it open, or they wait for each other:

```sh
ssh -N -L 45434:localhost:45434 you@your-server
```

**2. Make a sign-in code on the server:**

```sh
sudo docker compose exec web opendual-web link
```

**3. Open your address and enter the code.** It works once, for 10 minutes. That browser then stays signed in until you sign out under **Settings → Sign out**, or don't use it for 30 days.

Whoever is signed in is you: they can read your chats, answer approvals and change settings. Don't make a code for someone else, and don't put this address on the open internet with Tailscale Funnel or a public proxy. Use it on a server where nobody else has a login, and don't serve another app under a path of the same address: that app's pages could act as you.

To see the browsers that are signed in, or sign them out from the server:

```sh
sudo docker compose exec web opendual-web browsers
sudo docker compose exec web opendual-web sign-out all
```

To get links that open your address and sign in by themselves, add the address to the file named `.env` beside `compose.yaml`, for example `OPENDUAL_WEB_URL=https://my-server.tail1234.ts.net`, and run `sudo docker compose up -d`.

A few things still need the desktop app, such as switching between several servers.

## Your phone

Install Tailscale on the server itself (not in Docker) and on your phone, and sign in to the same account on both. Then turn on phone access in the desktop app while it is using the server, and scan the code.

## What is open to the internet

Nothing. OpenDual listens only on the server's own `127.0.0.1` and, once you turn on phone access, on its Tailscale address. The desktop app connects through SSH, and a browser through Tailscale or SSH. You don't need to open ports 45432, 45433 or 45434 in a firewall, and you should not put a public proxy in front of them.

OpenDual's services run without root rights and can write only to the folders below. A short start-up step runs as root to hand them those folders. `seccomp.json` is Docker's own list of what a container may ask of the system, plus what your bots' browser needs to keep each web page in a sandbox.

## Programs your bots run

Bots with file access can run programs on your server: ffmpeg, Python, Node.js, Chromium and anything they install. So a bot can render a video or convert files by itself, then link the finished file in the chat for you to download.

These programs run in a container of their own, named `commands`. It has your project folders in `/srv/opendual` and nothing else: not your keys, chats or settings. It can't reach your private network, or anything that listens only on the server itself. A program gets no internet unless the bot asks for it. After a bot has read an email or a web page in a chat, it needs your approval there before it runs a program with internet.

A program can go on for up to 12 hours after the bot's reply, and the bot tells you when it ends. Restarting OpenDual ends it. A site that a bot serves there opens only in that bot's own browser, which you can use in its Computer tab. Nothing is published on your server.

Before a request first changes a project folder, OpenDual keeps a copy of it, so you can ask the bot to undo. It keeps up to 20 copies and 2 GB, stores each file once, and always leaves 1 GB of the disk free. Files over 200 MB and installed packages, such as `node_modules`, are not kept. A file you delete stays in these copies until newer ones replace them. To remove them all, delete `/var/lib/opendual/project-history`.

Everything in `/srv/opendual` is open to every program, whichever bot runs it, so don't keep passwords there. To turn programs off, delete the `commands` part and the `OPENDUAL_COMMANDS_SOCKET` line of the `host` part from `compose.yaml`, then run `sudo docker compose up -d --remove-orphans`.

## Where your data is

| Folder on the server | What it holds |
|---|---|
| `/var/lib/opendual` | Chats, memory, settings, keys, the ChatGPT sign-in, paired phones and signed-in browsers |
| `/srv/opendual` | The project folders your bots work in |

Keys are kept there unencrypted, in files only root and OpenDual can read. OpenDual runs as account number 10001. If you copy a project into `/srv/opendual` yourself, hand it over so your bots can save in it:

```sh
sudo chown -R 10001:10001 /srv/opendual/my-project
```

## Update

Back up first. On a beta, change the version in `.env` to the newer one. Then:

```sh
sudo docker compose pull
sudo docker compose up -d
```

If your `compose.yaml` has no `commands` part, download both files again as in step 1 before you update. Your bots need them for their browser and to run programs. If you changed `compose.yaml` yourself, make the same changes again.

To stay on one version, put its release tag in a file named `.env` beside `compose.yaml`, for example `OPENDUAL_IMAGE=ghcr.io/gatt101/opendual:v0.1.0-beta.2`. Betas are only installed this way: an update never moves a server to one.

## Back up and restore

```sh
sudo docker compose stop
sudo sh -c 'umask 077; tar -C / -czf opendual-backup.tar.gz var/lib/opendual srv/opendual'
sudo docker compose up -d
```

The backup contains your keys. Only root can read the file; keep any copy of it private. To restore it, move the current folders aside and unpack it:

```sh
sudo docker compose down
sudo mv /var/lib/opendual /var/lib/opendual.old
sudo mv /srv/opendual /srv/opendual.old
sudo tar -C / -xzf opendual-backup.tar.gz
sudo docker compose up -d
```

If you are going back after an update, also set the older version as above. An older version may not open data that a newer one has changed, so restore the backup you made before updating.

## Chat in a terminal

```sh
sudo docker compose exec host opendual
```

## If something is wrong

- **See what happened:** `sudo docker compose logs`.
- **"Already in use by something else":** one of the folders above holds files that this install did not make, for example from the [install without Docker](vps-install.md). OpenDual changes nothing in that case. Use one kind of install on a server.
- **The Computer tab says the browser could not start:** download `compose.yaml` and `seccomp.json` again as in step 1, then run `sudo docker compose up -d`.
- **Remove OpenDual:** `sudo docker compose down --volumes`. Your data stays in the two folders until you delete them.

## Build the image yourself

From a checkout of this repository:

```sh
sudo DOCKER_BUILDKIT=1 docker build -f deploy/docker/Dockerfile -t opendual:local .
cd deploy/docker
echo OPENDUAL_IMAGE=opendual:local > .env
sudo docker compose up -d
```
