# OpenDual VPS installation

This deployment targets Ubuntu 24.04 on x86-64 with systemd and one owner. Use SSH for terminal access. The phone companion can use Tailscale or a local SSH tunnel on the phone. Keep ports 45432 and 45433 closed to public ingress and avoid public proxies, port forwarding and Tailscale Funnel.

## Install and set up

Install Git, curl, iproute2, Node.js 24 and Corepack from trusted sources. Node and Corepack must be available on the system path for systemd. Verify the OpenDual commit you plan to deploy in a local checkout. Run these commands from that checkout.

```sh
git rev-parse HEAD
sudo bash deploy/vps/manage install "$(git rev-parse HEAD)"
sudo opendual setup
sudo opendual health
```

Install uses the given full commit ID and the repository's frozen pnpm lockfile. It installs production dependencies for the host, terminal, companion and their workspace packages. Application files live in `/opt/opendual`. The dedicated `opendual` account has a nologin shell and no administrative group. Run the owner commands from your usual account over SSH with sudo.

To use your ChatGPT plan instead of an API key, choose `codex`. Setup installs a pinned Codex under `/opt/opendual/codex`, prints a page and a code to approve on any device, lists the models your plan offers, and asks for one. No API key is stored; the sign-in stays in a folder only the `opendual` account can read.

Setup asks for your name, IANA time zone, OpenAI, Anthropic or OpenCode Console provider, model ID, project folder and API key. It makes one small model call and saves the configuration after the call succeeds. The key is entered with echo disabled and stored in a root-owned mode-0600 file. systemd makes a private runtime copy available to the host. The project folder must live under `/srv/opendual` and be writable by the dedicated account. The built-in shell is disabled in this server mode, and MCP servers can be added by web address only, never as commands.

## Manage it from the desktop app

Add the server in the desktop app under **Settings → Server** and switch to it. Settings then changes the server: its model and API keys, ChatGPT sign-in, apps, MCP servers, project folder and phones. It keeps its own of each, separate from your computer's. Keys and tokens saved this way are kept unencrypted in `/var/lib/opendual/host`, in files only the `opendual` account and root can read, and backups contain them. What you save in Settings stays until you change it or run setup again. Setup replaces the model, its key and the project folder; the rest stays.

## Chat and schedules

```sh
sudo opendual chat
sudo opendual chat --chats
sudo opendual chat --resume CHAT_ID
```

Ask your Dual to schedule a reminder or routine in a chat. Use the chat ID to reopen the transcript and read the result. When the host returns after downtime, missed occurrences of a recurring routine are combined into one run. Use the service journal to diagnose failed runs and startup problems.

```sh
sudo journalctl -u opendual-host -u opendual-phone
```

## Pair a phone

For Tailscale, first connect the VPS and the phone to your tailnet. Restrict access using your tailnet policy. The companion binds to the VPS IPv4 address on `tailscale0`. The host stays on loopback.

```sh
sudo opendual phone-access tailscale
sudo opendual pair
sudo opendual devices
sudo opendual revoke DEVICE_ID
```

Scan the QR in the OpenDual phone app. In SSH mode, the companion binds to loopback. To pair in that mode, establish a local SSH forward on the phone from port 45433 to the VPS's `127.0.0.1:45433`, keep the tunnel active, then pair. Switch back with `sudo opendual phone-access ssh`. The administrative commands use a filesystem-protected Unix socket on the VPS.

You can also turn phone access on or off and pair a phone from the desktop app. Turning it on there always uses the Tailscale address. `sudo opendual phone-access` replaces that choice.

## Update, back up and restore

Run updates from a checkout containing the verified target commit. Update retains the previous release and takes a pre-update backup. Rollback restores that release and its pre-update state. Back up any newer data you want to retain before rolling back.

```sh
sudo opendual backup
sudo opendual update FULL_COMMIT_ID
sudo opendual rollback
sudo opendual restore /var/backups/opendual/backup.BACKUP_ID
```

Backup briefly stops both services so the state is consistent. The resulting root-only directory contains host state, device pairing state, provider configuration and the release ID. Back up project files separately. Keep off-server backups private because they contain the API key and pairing credentials. For restore, put the whole trusted backup directory under `/var/backups/opendual` with root-only access, install the same release, then run restore. Restore replaces the live state and retains the former state in a root-only `pre-restore` directory.

```sh
sudo opendual uninstall
```

Uninstall removes the services and installed code. State, project files, configuration and backups are retained.
