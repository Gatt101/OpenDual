#!/bin/sh
# Installs OpenDual on a Linux server. Run it again to repair or update it; your data and settings stay.
#
#   curl -fsSL https://raw.githubusercontent.com/Gatt101/OpenDual/main/deploy/install.sh | sudo sh
#
# It asks before it installs Docker, opens the page to the internet or changes a firewall. Everything is in functions,
# called on the last line, so a download that breaks off runs nothing.
set -eu
umask 022

REPO=Gatt101/OpenDual
IMAGE=ghcr.io/gatt101/opendual
HOME_DIR=/opt/opendual
AGAIN="curl -fsSL https://raw.githubusercontent.com/$REPO/main/deploy/install.sh | sudo sh"

usage() {
    cat <<TEXT
Installs OpenDual on this server, or repairs and updates it.

  $AGAIN

Options go after "sudo sh -s --":

  --link             Open it in any browser, at https:// on this server's own address
  --address <name>   The same, at a domain name that points here
  --tailscale        Open it only from your own Tailscale devices
  --private          Open it only over SSH, or from the desktop app
  --version <tag>    One version, such as v0.1.0-beta.3
  --yes              Install Docker and open the firewall without asking
TEXT
}

say() { printf '%s\n' "$*"; }
line() { printf '  %-22s %s\n' "$1" "$2"; }
fail() {
    printf '\n%s\n' "$*" >&2
    exit 1
}

# The script itself arrives on standard input, so answers come from the terminal.
ask() {
    printf '%s' "$1" >/dev/tty
    read -r answer </dev/tty || fail "Stopped. Run the same command again to go on."
}
agree() {
    [ "$yes" = no ] || return 0
    [ "$person" = yes ] || return 1
    ask "$1 [Y/n] "
    case "$answer" in "" | [Yy]*) return 0 ;; *) return 1 ;; esac
}

saved() { [ ! -f "$HOME_DIR/.env" ] || sed -n "s/^$1=//p" "$HOME_DIR/.env" | tail -n 1; }
save() {
    touch "$HOME_DIR/.env"
    chmod 0600 "$HOME_DIR/.env"
    { grep -v "^$1=" "$HOME_DIR/.env" || true; [ -z "$2" ] || printf '%s=%s\n' "$1" "$2"; } >"$HOME_DIR/.env.new"
    chmod 0600 "$HOME_DIR/.env.new"
    mv "$HOME_DIR/.env.new" "$HOME_DIR/.env"
}

# Runs a long command and shows its output only when it fails.
quietly() {
    log=$(mktemp)
    if "$@" >"$log" 2>&1; then rm -f "$log"; return 0; fi
    tail -n 15 "$log" >&2
    rm -f "$log"
    return 1
}

check_server() {
    say "Looking at this server"
    [ "$(uname -s)" = Linux ] || fail "This is for a Linux server. For your own computer, see https://github.com/$REPO#get-started"
    [ "$(id -u)" = 0 ] || fail "This needs sudo:

  $AGAIN"
    case "$(uname -m)" in
    x86_64 | amd64 | aarch64 | arm64) ;;
    *) fail "OpenDual needs an x86-64 or ARM 64-bit server. This one is $(uname -m)." ;;
    esac
    command -v curl >/dev/null || fail "curl is missing. Install it, then run this again."
    if [ -e "$HOME_DIR/current" ] || [ -e /etc/systemd/system/opendual-host.service ]; then
        fail "OpenDual already runs here without Docker. Use one kind of install on a server: https://github.com/$REPO/blob/main/docs/vps-install.md"
    fi

    memory=$(awk '/^MemTotal:/ { print int($2 / 1024) }' /proc/meminfo)
    [ "$memory" -ge 850 ] || fail "This server has $memory MB of memory. OpenDual needs at least 1 GB, and 2 GB for its browser."
    if [ "$memory" -ge 1700 ]; then line Memory "$memory MB"; else line Memory "$memory MB. Enough to chat, but its browser needs 2 GB."; fi

    if [ -f "$HOME_DIR/.env" ]; then needed=3; else needed=8; fi
    free=$(df -Pk /var/lib | awk 'NR == 2 { print int($4 / 1048576) }')
    [ "$free" -ge "$needed" ] || fail "This server has $free GB of free disk space. OpenDual needs $needed GB."
    line "Free disk" "$free GB"
}

check_docker() {
    if ! command -v docker >/dev/null; then
        line Docker "missing"
        agree "Install Docker now, with Docker's own script from get.docker.com?" ||
            fail "OpenDual needs Docker. Install it (https://docs.docker.com/engine/install/), or run this again with --yes."
        say "Installing Docker. This takes a minute or two."
        script=$(mktemp)
        curl -fsSL https://get.docker.com -o "$script" || fail "Docker's install script could not be downloaded."
        quietly sh "$script" || fail "Docker could not be installed. Its message is above."
        rm -f "$script"
    fi
    if ! docker info >/dev/null 2>&1 && command -v systemctl >/dev/null; then systemctl enable --now docker >/dev/null 2>&1 || true; fi
    docker=$(docker version --format '{{.Server.Version}}' 2>/dev/null) || fail "Docker is installed but not running. Start it with: sudo systemctl enable --now docker"
    major=${docker%%.*}
    case "$major" in "" | *[!0-9]*) major=0 ;; esac
    [ "$major" -ge 25 ] || fail "Docker $docker is too old. OpenDual needs 25 or newer: https://docs.docker.com/engine/install/"
    docker compose version >/dev/null 2>&1 || fail "Docker is here without Compose. Install the docker-compose-plugin package, then run this again."
    line Docker "$docker"
}

is_public() {
    case "$1" in
    *[!0-9.]* | *.*.*.*.* | "" | 0.* | 10.* | 127.* | 169.254.* | 192.168.* | 172.1[6-9].* | 172.2[0-9].* | 172.3[01].* | 100.6[4-9].* | 100.[7-9][0-9].* | 100.1[01][0-9].* | 100.12[0-7].*) return 1 ;;
    *.*.*.*) return 0 ;;
    *) return 1 ;;
    esac
}
# Many clouds give the server a private address and pass a public one on to it. Then Cloudflare is asked which one it sees.
public_address() {
    own=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n 1)
    is_public "$own" || own=$(curl -4 -fsS --max-time 10 https://1.1.1.1/cdn-cgi/trace 2>/dev/null | sed -n 's/^ip=//p')
    is_public "$own" || return 1
    printf '%s' "$own"
}
tailscale_name() { tailscale status --json 2>/dev/null | sed -n 's/^ *"DNSName": "\(.*\)\.",*$/\1/p' | head -n 1; }

# An earlier install by hand, in another folder. Its settings come along; the data is in the same place for both.
take_over() {
    before=$(docker ps -a --filter label=com.docker.compose.project=opendual --format '{{.Label "com.docker.compose.project.working_dir"}}' | head -n 1)
    if [ ! -f "$HOME_DIR/.env" ] && [ -n "$before" ] && [ -f "$before/.env" ]; then
        install -D -m 0600 "$before/.env" "$HOME_DIR/.env"
        line Settings "taken over from $before"
    fi
}

choose_reach() {
    [ -n "$reach" ] || reach=$(saved OPENDUAL_REACH)
    # Installed by hand before, with an address of its own.
    if [ -z "$reach" ] && [ -n "$(saved OPENDUAL_WEB_URL)" ]; then reach=own; fi
    if [ -z "$reach" ] && [ "$person" = no ]; then reach=private; fi
    if [ -z "$reach" ]; then
        say
        say "Where will you open me?"
        say
        say "  1. In any browser, at this server's own address. Anyone who finds it sees a"
        say "     sign-in page, and only a code from this server gets in."
        say "  2. Only on my own devices, with Tailscale."
        say "  3. Only from the desktop app or over SSH. Nothing is open to the internet."
        say
        while [ -z "$reach" ]; do
            ask "Choose 1 to 3: "
            case "$answer" in 1) reach="link" ;; 2) reach="tailscale" ;; 3) reach="private" ;; esac
        done
    fi
    case "$reach" in
    link)
        [ -n "$address" ] || address=$(saved OPENDUAL_ADDRESS)
        [ -n "$address" ] || address=$(public_address) || fail "This server has no public IPv4 address that could be found. Give a domain name that points here with --address, or use --tailscale or --private."
        check_ports ;;
    tailscale)
        command -v tailscale >/dev/null || fail "Tailscale is not on this server yet. Install it from https://tailscale.com/download/linux, run: sudo tailscale up
Then run this again."
        address=$(tailscale_name)
        [ -n "$address" ] || fail "Tailscale is here but not signed in. Run: sudo tailscale up
Then run this again." ;;
    esac
}

check_ports() {
    # Already open, and allowed when it was. An update from Settings has nobody to ask.
    if [ -n "$(docker ps -q --filter label=com.docker.compose.project=opendual --filter label=com.docker.compose.service=link)" ]; then return 0; fi
    if command -v ss >/dev/null; then
        used=$(ss -Hltnp '( sport = :80 or sport = :443 )' 2>/dev/null | sed -n 's/.*users:(("\([^"]*\)".*/\1/p' | sort -u | head -n 1)
        [ -z "$used" ] || fail "Something on this server ($used) already uses port 80 or 443, which the web link needs.
Stop it and run this again, or choose another way in with --tailscale or --private."
    fi
    if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q '^Status: active'; then
        agree "This server's firewall (ufw) is on. Open ports 80 and 443 in it?" || fail "The web link needs ports 80 and 443. Choose another way in with --tailscale or --private."
        quietly ufw allow 80,443/tcp || fail "The firewall could not be changed."
    elif command -v firewall-cmd >/dev/null && firewall-cmd --state >/dev/null 2>&1; then
        agree "This server's firewall (firewalld) is on. Open ports 80 and 443 in it?" || fail "The web link needs ports 80 and 443. Choose another way in with --tailscale or --private."
        if ! quietly firewall-cmd --permanent --add-service=http --add-service=https || ! quietly firewall-cmd --reload; then fail "The firewall could not be changed."; fi
    fi
}

# The newest full release, or the newest beta while there is none.
newest() {
    curl -fsSL "https://api.github.com/repos/$REPO/releases?per_page=30" | awk -F'"' '
        $2 == "tag_name" { tag = $4 }
        $2 == "prerelease" { if ($0 ~ /false/) { print tag; found = 1; exit } if (beta == "") beta = tag }
        END { if (!found && beta != "") print beta }'
}

get_files() {
    mkdir -p "$HOME_DIR"
    new=$(mktemp -d)
    for file in compose.yaml seccomp.json Caddyfile opendual; do
        if [ -n "${OPENDUAL_FILES:-}" ]; then
            cp "$OPENDUAL_FILES/$file" "$new/$file"
        else
            curl -fsSL "https://raw.githubusercontent.com/$REPO/$version/deploy/docker/$file" -o "$new/$file" 2>/dev/null ||
                fail "Could not download $file of $version. If that version is older than this installer, follow its own guide: https://github.com/$REPO/blob/$version/docs/docker-install.md"
        fi
    done
}

# For the Update button in Settings. OpenDual cannot control Docker or this server, and should not: it leaves an empty
# file, and systemd then runs the same update as "sudo opendual update".
watch_for_updates() {
    mkdir -p /var/lib/opendual/updates
    rm -f /var/lib/opendual/updates/status
    [ -d /run/systemd/system ] || return 0
    cat >/etc/systemd/system/opendual-update.service <<'TEXT'
[Unit]
Description=Update OpenDual, asked for in its settings
After=docker.service network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/bin/opendual update-requested
TEXT
    cat >/etc/systemd/system/opendual-update.path <<'TEXT'
[Unit]
Description=Wait for an OpenDual update to be asked for

[Path]
PathExists=/var/lib/opendual/host/update-requested

[Install]
WantedBy=multi-user.target
TEXT
    if systemctl daemon-reload && systemctl enable --now opendual-update.path >/dev/null 2>&1; then touch /var/lib/opendual/updates/ready; fi
}

put_files() {
    if [ -f "$HOME_DIR/compose.yaml" ] && ! cmp -s "$new/compose.yaml" "$HOME_DIR/compose.yaml"; then cp "$HOME_DIR/compose.yaml" "$HOME_DIR/compose.yaml.old"; fi
    for file in compose.yaml seccomp.json Caddyfile; do install -m 0644 "$new/$file" "$HOME_DIR/$file"; done
    install -m 0755 "$new/opendual" /usr/local/bin/opendual
    rm -rf "$new"
    save OPENDUAL_IMAGE "$image"
    save OPENDUAL_REACH "$reach"
    [ "$reach" != own ] || return 0
    if [ "$reach" = link ]; then
        save COMPOSE_PROFILES link
        save OPENDUAL_ADDRESS "$address"
    else
        save COMPOSE_PROFILES ""
        save OPENDUAL_ADDRESS ""
    fi
    if [ "$reach" = private ]; then save OPENDUAL_WEB_URL ""; else save OPENDUAL_WEB_URL "https://$address"; fi
}

start() {
    say
    if [ -n "${OPENDUAL_IMAGE:-}" ]; then
        image=$OPENDUAL_IMAGE
        version=${OPENDUAL_IMAGE##*:}
    else
        [ -n "$version" ] || version=$(newest) || true
        [ -n "$version" ] || fail "Could not ask GitHub which version is newest. Try again in a few minutes, or name one with --version."
        image=$IMAGE:$version
    fi
    get_files
    old=$(saved OPENDUAL_IMAGE)
    if ! docker image inspect "$image" >/dev/null 2>&1; then
        say "Getting OpenDual $version. This is about 1 GB, so it takes a few minutes."
        quietly docker pull "$image" || fail "OpenDual $version could not be downloaded. If it came out just now, try again in a few minutes."
    fi
    # A newer version may change the data, so there is a copy from before.
    if [ -n "$old$before" ] && [ "$old" != "$image" ]; then
        say "Copying your data before the update."
        quietly sh "$new/opendual" backup leave-stopped || fail "The copy could not be made, so nothing was updated."
    fi
    put_files
    cd "$HOME_DIR"
    # Compose leaves a service running when its profile is no longer chosen, and this one is open to the internet.
    if [ "$reach" != link ]; then quietly docker compose --profile link rm --stop --force link || fail "The web link could not be closed. Ports 80 and 443 may still be open. Its message is above."; fi
    say "Starting OpenDual $version."
    quietly docker compose up -d --remove-orphans --wait --wait-timeout 180 || fail "OpenDual did not start. See why with: sudo opendual logs"
    watch_for_updates
    # After the page is there, since Tailscale is told where to find it.
    if [ "$reach" = tailscale ]; then
        tailscale serve --bg 45434 >/dev/null || fail "OpenDual runs, but Tailscale did not pass its page on. Its message is above. Fix that, then run this again."
    fi
}

finish() {
    if [ "$person" = no ]; then
        say "
OpenDual is running. Next, on this server:

  sudo opendual setup    A few questions about you, and the model
  sudo opendual link     A link that signs your browser in"
        return 0
    fi
    # Asks nothing when it was answered before. Whoever stops here can go on later.
    docker compose exec -e OPENDUAL_SETUP=installer host opendual setup --if-new </dev/tty || say "You can finish this later with: sudo opendual setup"
    say
    shown=0
    opendual link || shown=1
    say "
  Talk to me here          sudo opendual
  Sign in another browser  sudo opendual link
  Update me                sudo opendual update
  Everything else          sudo opendual help"
    return "$shown"
}

main() {
    reach='' address='' version='' yes=no person=no answer='' before=''
    if [ -t 1 ] && (: </dev/tty) 2>/dev/null; then person=yes; fi
    while [ $# -gt 0 ]; do
        case "$1" in
        --link) reach="link" ;;
        --address) reach="link"; address=${2:-}; [ $# -lt 2 ] || shift
            case "$address" in "" | -* | *[!A-Za-z0-9.-]*) fail "Give a name such as dual.example.com after --address." ;; esac ;;
        --tailscale | --private) reach=${1#--} ;;
        --version) version=${2:-}; [ $# -lt 2 ] || shift
            case "$version" in v[0-9]*) ;; *) fail "Give a version such as v0.1.0-beta.3 after --version." ;; esac
            case "$version" in *[!A-Za-z0-9.-]*) fail "That is not a version." ;; esac ;;
        --yes) yes=yes ;;
        --help) usage; exit 0 ;;
        *) usage >&2; exit 1 ;;
        esac
        shift
    done
    say "
  ( You )( Dual )   OpenDual
                    One human. Two presences.
"
    check_server
    check_docker
    take_over
    choose_reach
    start
    finish
}

main "$@"
