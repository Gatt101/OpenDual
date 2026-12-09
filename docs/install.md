# Install OpenDual on Windows

OpenDual runs on your own computer. The installer sets up the desktop app; the first time it opens, it walks you through choosing a model and trying a first task. You don't need a terminal.

## Install

1. Download `OpenDual-Setup-<version>-x64.exe` from [GitHub Releases](https://github.com/Gatt101/OpenDual/releases). Each release lists the file's SHA-256 checksum, so you can check the download wasn't corrupted. The checksum isn't proof of who built the file; a code signature will be, once the installer is signed.
2. Run it. It installs for your Windows account only, so it needs no administrator rights. You can choose the folder.
3. If Windows SmartScreen says it protected your PC, the installer isn't code-signed yet. Choose **More info**, check that the publisher and file name match the release, then choose **Run anyway**.
4. Open **OpenDual** from the Start menu.

## First run

Setup asks for three things, and each is saved as you go. If you close the app partway through, it picks up where you stopped.

1. **You:** your name and time zone, and a summary of what stays on this computer.
2. **A model:**
   - If you have a ChatGPT plan, OpenDual looks for Codex first. Sign in to Codex with ChatGPT, choose **Check again**, then **Use Codex**.
   - Otherwise, pick a provider, paste its API key, choose **Save key**, then **Test connection**. If you can't connect yet, choose **Set up the model later** and finish it in **Settings**.
   - Ollama and LM Studio run models on this computer and need no key.
3. **A first task:** save a note or set a reminder. OpenDual asks before it saves anything; choose **Approve** on the card that appears. The timeline on the right shows each step it took. Codex runs its own tools in its own sandbox and doesn't ask, so with Codex the first tasks are a look at your workspace or a plan for the day.

You can pair your phone and connect Gmail or Google Calendar any time from **Settings**.

## Where your data is

Everything is in `%APPDATA%\OpenDual`:

| | |
|---|---|
| `host-data\` | Conversations, memory, notes, reminders, routines, settings and run logs |
| `*-key.bin` | API keys, encrypted with Windows' data protection for your account |
| `phone-access.json`, `companion-data\` | Phone pairing |

To see if something is wrong, open **Settings → Status**. It shows whether the local host is running, and it checks the model, connected apps and phone access. You can also restart the host or open the data folder from there.

## Update

Download the newer installer and run it. It replaces the app and leaves `%APPDATA%\OpenDual` as it is. The new version upgrades your data the first time it starts. Close OpenDual before you update.

## Uninstall

Open **Settings → Apps → Installed apps** in Windows, find **OpenDual** and choose **Uninstall**. This removes the app but keeps your data, so a later reinstall finds it.

To remove your data as well, delete `%APPDATA%\OpenDual` after uninstalling. This permanently deletes your conversations, memory and saved keys. Connected apps stay authorized with Composio until you disconnect them there.

## Report a problem

Open **Settings → Status** and choose **Copy diagnostics**. Paste the report into a [GitHub issue](https://github.com/Gatt101/OpenDual/issues). The report lists versions and the state of each setting. It leaves out keys, messages, notes, memory and account names.
