#!/usr/bin/env bash
# =============================================================================
# WebDep one-line installer
#
#   Both (dashboard + host apps on this VPS)   — recommended for 1 VPS:
#     curl -fsSL https://raw.githubusercontent.com/justnixx/WebDep/main/install.sh | sudo bash
#
#   Core only (dashboard, no apps on this VPS):
#     curl -fsSL https://raw.githubusercontent.com/justnixx/WebDep/main/install.sh | sudo bash -s -- core
#
#   Node only (extra VPS joining an existing dashboard):
#     curl -fsSL https://raw.githubusercontent.com/justnixx/WebDep/main/install.sh | sudo bash -s -- node --join https://<PANEL_DOMAIN> --token <TOKEN>
#
# Options:
#   --dir <path>        Install folder (default: /opt/webdep)
#   --branch <name>     Git branch to install (default: main)
#   --repo <owner/name> GitHub repository to install from (default: justnixx/WebDep)
#   --domain <name>     Serve the panel on this domain over HTTPS (the menu asks for it)
#                       The menu also asks for the admin username and password.
#   --join <url>        Node: Core panel URL
#   --token <token>     Node: enrollment token from the panel (Cluster -> Add Node)
#   --name <name>       Node: display name        --region <region>   Node: region label
#   --public-ip <ip>    Node: public IP override
#   --uninstall [level] Uninstall. Without a level a menu asks (no keyboard: 'services').
#                         services   remove the services; every file stays
#                         save-data  delete WebDep, moving data/ and .env to /var/backups first
#                         all        delete WebDep with its apps, databases and backups
#                         all-caddy  'all', and also uninstall Caddy with its sites and certificates
#   --yes               Do not ask to type DELETE (for scripts)
#
# Run with no role on an interactive terminal to get a menu (install / update / status / uninstall).
# Re-running the same command repairs/updates an existing install; data/ and .env are kept.
# =============================================================================
set -euo pipefail

# Everything lives in main() so bash reads the whole script before running it:
# under `curl | bash`, child commands could otherwise swallow the rest of the script from stdin.
main() {
REPO="${WEBDEP_REPO:-justnixx/WebDep}"
INSTALL_DIR="${WEBDEP_DIR:-/opt/webdep}"
DIR_GIVEN="${WEBDEP_DIR:-}"
BRANCH="${WEBDEP_BRANCH:-main}"
ROLE=""
UNINSTALL=0
LEVEL=""
ASSUME_YES=0
NODE_ARGS=()
JOIN_URL=""
JOIN_TOKEN=""
DOMAIN="${WEBDEP_DOMAIN:-}"
PANEL_IP=""
ADMIN_USER=""
ADMIN_PASS=""
PASS_MADE=0

say()  { printf '\033[1;36m[webdep]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[webdep]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[webdep] ERROR:\033[0m %s\n' "$*" >&2; exit 1; }

need_value() { [[ -n "${2:-}" && "${2:0:2}" != "--" ]] || die "Option $1 needs a value."; }

while [[ $# -gt 0 ]]; do
    case "$1" in
        both|all|core|node) ROLE="$1" ;;
        --both|--all|--core|--node) ROLE="${1#--}" ;;
        --dir|--path) need_value "$1" "${2:-}"; INSTALL_DIR="$2"; DIR_GIVEN=1; shift ;;
        --branch) need_value "$1" "${2:-}"; BRANCH="$2"; shift ;;
        --repo) need_value "$1" "${2:-}"; REPO="$2"; shift ;;
        --join) need_value "$1" "${2:-}"; JOIN_URL="$2"; shift ;;
        --token) need_value "$1" "${2:-}"; JOIN_TOKEN="$2"; shift ;;
        --domain) need_value "$1" "${2:-}"; DOMAIN="$2"; shift ;;
        --name|--region|--public-ip) need_value "$1" "${2:-}"; NODE_ARGS+=("$1" "$2"); shift ;;
        --uninstall|uninstall)
            UNINSTALL=1
            case "${2:-}" in services|save-data|all|all-caddy) LEVEL="$2"; shift ;; esac ;;
        --yes) ASSUME_YES=1 ;;
        -h|--help) sed -n '2,33p' "$0" 2>/dev/null || echo "See https://github.com/${REPO}#readme"; exit 0 ;;
        *) die "Unknown option '$1'. Use: both | core | node [--join URL --token TOKEN] [--dir PATH]" ;;
    esac
    shift
done
[[ "$ROLE" == "all" ]] && ROLE="both"

[[ "$(id -u)" -eq 0 ]] || die "Please run as root. Put 'sudo' before 'bash', e.g.:  curl -fsSL <url> | sudo bash"
[[ "$(uname -s)" == "Linux" ]] || die "This installer supports Linux servers only (Ubuntu/Debian/Fedora/RHEL)."

do_status() {
    local svc state any=0
    for svc in webdep-core webdep-node webdep; do
        [[ -f "/etc/systemd/system/${svc}.service" ]] || continue
        any=1
        state=$(systemctl is-active "$svc" 2>/dev/null || true)
        printf '    %-12s %s\n' "$svc" "${state:-unknown}"
    done
    [[ "$any" == "1" ]] || say "WebDep is not installed on this server."
}

# ask <var> <question> [default]  — reads from the keyboard on fd 3 (works under `curl | bash`).
ask() {
    local __var="$1" __q="$2" __def="${3:-}" __ans=""
    if [[ -n "$__def" ]]; then
        read -r -u 3 -p "  ${__q} [${__def}]: " __ans || true
    else
        read -r -u 3 -p "  ${__q}: " __ans || true
    fi
    printf -v "$__var" '%s' "${__ans:-$__def}"
}

# ask_hidden <var> <question> — like ask, but nothing typed is shown.
ask_hidden() {
    local __var="$1" __ans="" __tty
    # Echo is switched off on fd 3 itself: 'read -s' alone does not do that in every bash version.
    __tty=$(stty -g <&3 2>/dev/null || true)
    if [[ -n "$__tty" ]]; then
        # shellcheck disable=SC2064  # the saved settings as they are now
        trap "stty '$__tty' <&3; echo; exit 130" INT TERM
        stty -echo <&3
    fi
    IFS= read -r -s -u 3 -p "  ${2}: " __ans || true
    if [[ -n "$__tty" ]]; then
        stty "$__tty" <&3
        trap - INT TERM
    fi
    echo ""
    printf -v "$__var" '%s' "$__ans"
}

# True when this folder already has an admin login, which an update must never change.
has_login() { grep -qE '^ADMIN_PASSWORD=.' "${INSTALL_DIR}/.env" 2>/dev/null; }

# 20 letters and digits that are hard to mix up. Reads a fixed amount, so it always ends.
make_password() {
    local chars
    chars=$(head -c 2048 /dev/urandom | LC_ALL=C tr -dc 'A-HJ-NP-Za-km-z2-9')
    printf '%s' "${chars:0:20}"
}

# Asks for the admin login, with the same rules as the panel (src/api/users.rs).
ask_login() {
    local again=""
    echo "  Choose how you sign in to the panel."
    while true; do
        ask ADMIN_USER "Admin username" "admin"
        [[ "$ADMIN_USER" =~ ^[A-Za-z0-9_.-]{3,32}$ ]] && break
        warn "Use 3-32 characters: letters, numbers, dot, dash or underscore."
    done
    while true; do
        ask_hidden ADMIN_PASS "Admin password, hidden while you type (Enter to generate one)"
        if [[ -z "$ADMIN_PASS" ]]; then
            ADMIN_PASS=$(make_password)
            [[ "${#ADMIN_PASS}" -eq 20 ]] || die "Could not generate a password."
            PASS_MADE=1
            return 0
        fi
        if [[ "${#ADMIN_PASS}" -lt 8 ]]; then warn "Use at least 8 characters."; continue; fi
        # The panel trims .env values, replaces "admin123" and takes "$argon2..." for a stored hash.
        if [[ "$ADMIN_PASS" == [[:space:]]* || "$ADMIN_PASS" == *[[:space:]] || "$ADMIN_PASS" == *[[:cntrl:]]* ]]; then
            warn "Do not start or end it with a space."; continue
        fi
        if [[ "$ADMIN_PASS" == "admin123" || "$ADMIN_PASS" == '$argon2'* ]]; then warn "Please choose another password."; continue; fi
        ask_hidden again "Type it again"
        [[ "$again" == "$ADMIN_PASS" ]] && return 0
        warn "The two passwords are not the same. Try again."
    done
}

# Puts the chosen login into .env before the panel starts for the first time. Once the admin has
# signed in, the panel replaces the password there with its hash.
save_login() {
    local src=.env tmp=".env.new.$$" line
    [[ -f .env ]] || src=.env.example
    ( umask 077; : > "$tmp" )
    {
        printf 'ADMIN_USERNAME=%s\n' "$ADMIN_USER"
        # Quoted: the panel takes off one pair of quotes and keeps everything inside as it is.
        printf "ADMIN_PASSWORD='%s'\n" "$ADMIN_PASS"
        if [[ -f "$src" ]]; then
            while IFS= read -r line || [[ -n "$line" ]]; do
                case "$line" in ADMIN_USERNAME=*|ADMIN_PASSWORD=*) ;; *) printf '%s\n' "$line" ;; esac
            done < "$src"
        fi
    } > "$tmp"
    mv -f "$tmp" .env
}

# The install folder: what --dir says, else what the installed service points at.
find_install_dir() {
    [[ -z "$DIR_GIVEN" ]] || return 0
    local svc dir
    for svc in webdep-core webdep webdep-node; do
        dir=$(sed -n 's/^WorkingDirectory=//p' "/etc/systemd/system/${svc}.service" 2>/dev/null | head -n1 || true)
        if [[ -n "$dir" ]]; then INSTALL_DIR="$dir"; return 0; fi
    done
}

# Never delete a folder that is not a WebDep install.
check_install_dir() {
    local dir
    dir=$(cd "$INSTALL_DIR" 2>/dev/null && pwd -P) || die "No folder at ${INSTALL_DIR}. Pass --dir <path>."
    [[ "$dir" != "/" ]] || die "Refusing to delete /."
    if ! grep -q '^name = "webdep"' "$dir/Cargo.toml" 2>/dev/null && [[ ! -d "$dir/data/control-pg" ]]; then
        die "${dir} does not look like a WebDep install. Nothing was changed."
    fi
    INSTALL_DIR="$dir"
}

# Apps and databases outlive the service (KillMode=process), so find them by control group,
# plus anything running a program from the install folder.
webdep_pids() {
    local proc exe
    cat /sys/fs/cgroup/system.slice/webdep{,-core,-node}.service/cgroup.procs \
        /sys/fs/cgroup/systemd/system.slice/webdep{,-core,-node}.service/cgroup.procs \
        /sys/fs/cgroup/webdep/*/cgroup.procs 2>/dev/null || true
    for proc in /proc/[0-9]*; do
        exe=$(readlink "$proc/exe" 2>/dev/null) || continue
        if [[ "$exe" == "$INSTALL_DIR"/* ]]; then echo "${proc#/proc/}"; fi
    done
}

stop_processes() {
    local pids
    pids=$(webdep_pids | sort -un | grep -vx "$$" || true)
    [[ -n "$pids" ]] || return 0
    say "Stopping hosted apps and databases..."
    # shellcheck disable=SC2086  # one argument per process id
    kill -TERM $pids 2>/dev/null || true
    sleep 10
    pids=$(webdep_pids | sort -un | grep -vx "$$" || true)
    # shellcheck disable=SC2086
    [[ -z "$pids" ]] || kill -KILL $pids 2>/dev/null || true
}

remove_services() {
    say "Stopping and removing WebDep services..."
    local svc
    for svc in webdep-node webdep-core webdep; do
        systemctl disable --now "$svc" >/dev/null 2>&1 || true
        rm -f "/etc/systemd/system/${svc}.service"
    done
    rm -f /etc/sudoers.d/webdep-firewall
    systemctl daemon-reload >/dev/null 2>&1 || true
}

remove_caddy() {
    if ! command -v caddy >/dev/null 2>&1; then say "Caddy is not installed."; return 0; fi
    say "Uninstalling Caddy..."
    systemctl disable --now caddy >/dev/null 2>&1 || true
    if command -v apt-get >/dev/null 2>&1; then DEBIAN_FRONTEND=noninteractive apt-get purge -y caddy >/dev/null
    elif command -v dnf >/dev/null 2>&1; then dnf remove -y caddy >/dev/null
    elif command -v yum >/dev/null 2>&1; then yum remove -y caddy >/dev/null
    else false
    fi || { warn "Could not uninstall the Caddy package. Its files were left in place."; return 0; }
    rm -rf /etc/caddy /var/lib/caddy
}

# Take WebDep's site import out of a Caddyfile that stays.
remove_caddy_import() {
    local file=/etc/caddy/Caddyfile tmp
    [[ -f "$file" ]] && grep -qF "${INSTALL_DIR}/" "$file" || return 0
    tmp=$(mktemp)
    awk -v dir="${INSTALL_DIR}/" '!($1 == "import" && index($0, dir))' "$file" > "$tmp"
    cat "$tmp" > "$file"
    rm -f "$tmp"
    systemctl reload caddy >/dev/null 2>&1 || true
}

save_data() {
    local dest
    dest="/var/backups/webdep-$(date +%Y%m%d-%H%M%S)"
    mkdir -p "$dest"
    chmod 700 "$dest"
    [[ ! -d "${INSTALL_DIR}/data" ]] || mv "${INSTALL_DIR}/data" "$dest/"
    [[ ! -f "${INSTALL_DIR}/.env" ]] || mv "${INSTALL_DIR}/.env" "$dest/"
    say "Your data and .env are in ${dest}"
    say "To restore: install again into ${INSTALL_DIR}, stop the service, copy them back, start it."
}

# do_uninstall <services|save-data|all|all-caddy>
do_uninstall() {
    local level="$1" answer=""
    find_install_dir
    if [[ "$level" == "services" ]]; then
        remove_services
        say "Done. Your files are still in ${INSTALL_DIR}. Apps already running stop at the next reboot."
        return 0
    fi

    check_install_dir
    if [[ "$ASSUME_YES" != "1" ]]; then
        # The menu has the keyboard open already; a flag such as '--uninstall all' does not.
        if ! ( : <&3 ) 2>/dev/null; then
            ( : </dev/tty ) 2>/dev/null || die "Deleting needs confirmation. Add --yes to run without a keyboard."
            exec 3</dev/tty
        fi
        echo ""
        case "$level" in
            save-data) warn "This deletes WebDep in ${INSTALL_DIR}. data/ and .env are moved to /var/backups." ;;
            all) warn "This PERMANENTLY deletes ${INSTALL_DIR}: every app, database and backup in it." ;;
            all-caddy) warn "This PERMANENTLY deletes ${INSTALL_DIR} (apps, databases, backups) and Caddy, including OTHER sites Caddy serves here." ;;
        esac
        ask answer "Type DELETE to continue" "no"
        [[ "$answer" == "DELETE" ]] || { say "Cancelled. Nothing was changed."; return 0; }
    fi

    remove_services
    stop_processes
    command -v wg-quick >/dev/null 2>&1 && wg-quick down webdep0 >/dev/null 2>&1 || true
    rm -f /etc/wireguard/webdep0.conf
    if [[ "$level" == "all-caddy" ]]; then remove_caddy; fi
    remove_caddy_import
    if [[ "$level" == "save-data" ]]; then save_data; fi
    cd /
    rm -rf -- "$INSTALL_DIR"
    say "WebDep was removed. Firewall rules and other installed packages were left as they are."
}

uninstall_menu() {
    local choice=""
    echo ""
    echo "  Uninstall WebDep - what should be removed?"
    echo "    1) Services only     - WebDep stops starting; every file stays"
    echo "    2) WebDep, save data - delete WebDep, keep a copy of data/ and .env"
    echo "    3) Everything        - WebDep, its apps, databases and backups"
    echo "    4) Everything + Caddy - also uninstall Caddy and its certificates"
    echo "    0) Cancel"
    echo ""
    ask choice "Choose an option" 0
    case "$choice" in
        1) do_uninstall services ;;
        2) do_uninstall save-data ;;
        3) do_uninstall all ;;
        4) do_uninstall all-caddy ;;
        0) say "Cancelled. Nothing was changed." ;;
        *) die "Invalid choice '${choice}'." ;;
    esac
}

if [[ "$UNINSTALL" == "1" ]]; then
    if [[ -n "$LEVEL" ]]; then
        do_uninstall "$LEVEL"
    elif ( : </dev/tty ) 2>/dev/null; then
        exec 3</dev/tty
        uninstall_menu
    else
        do_uninstall services
    fi
    exit 0
fi

# clean_domain <input> — "https://Panel.Example.com/" becomes "panel.example.com"; fails if it is no domain.
clean_domain() {
    local d="${1,,}"
    d="${d//[[:space:]]/}"
    d="${d#http://}"
    d="${d#https://}"
    d="${d%%/*}"
    [[ "$d" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || return 1
    printf '%s' "$d"
}

# Interactive menu when no role was given and a keyboard is attached.
if [[ -z "$ROLE" ]] && ( : </dev/tty ) 2>/dev/null; then
    exec 3</dev/tty
    echo ""
    echo "  ==============================================="
    echo "            WebDep - Easy Installer"
    echo "  ==============================================="
    echo "    1) Install Both  - dashboard + host websites here (best for 1 VPS)"
    echo "    2) Install Core  - dashboard only"
    echo "    3) Install Node  - extra server joining an existing dashboard"
    echo "    4) Update        - get the latest version"
    echo "    5) Status        - show whether WebDep is running"
    echo "    6) Uninstall     - choose what to remove"
    echo "    0) Exit"
    echo ""
    ask choice "Choose an option" 1
    case "$choice" in
        1) ROLE="both" ;;
        2) ROLE="core" ;;
        3) ROLE="node" ;;
        4) [[ -f "${INSTALL_DIR}/start.sh" ]] || ask INSTALL_DIR "Where is WebDep installed?" "$INSTALL_DIR"
           [[ -f "${INSTALL_DIR}/start.sh" ]] || die "No WebDep install found in ${INSTALL_DIR}."
           ( cd "$INSTALL_DIR" && bash ./start.sh --update </dev/null )
           exit 0 ;;
        5) do_status; exit 0 ;;
        6) uninstall_menu; exit 0 ;;
        0) exit 0 ;;
        *) die "Invalid choice '${choice}'." ;;
    esac
    if [[ "$ROLE" != "node" && -z "$DOMAIN" ]]; then
        echo "  Panel address: a domain gives the panel HTTPS. Point its DNS A record at this server."
        echo "  Without one the panel only opens through an SSH tunnel, never unencrypted."
        while true; do
            ask reply "Panel address, e.g. panel.yourdomain.com (Enter to add one later)" ""
            [[ -n "$reply" ]] || break
            if [[ "$reply" =~ ^(http://)?(([0-9]{1,3}\.){3}[0-9]{1,3})(:[0-9]+)?/?$ ]]; then
                PANEL_IP="${BASH_REMATCH[2]}"
                break
            fi
            DOMAIN=$(clean_domain "$reply") && break
            warn "'${reply}' is not a domain name. Example of the shape: panel.yourdomain.com"
        done
    fi
    ask INSTALL_DIR "Install folder" "$INSTALL_DIR"
    if [[ "$ROLE" != "node" ]]; then
        if has_login; then
            say "This panel already has an admin login. It stays as it is."
        else
            ask_login
        fi
    else
        echo "  (Get the URL and token from your dashboard: Nodes -> + Add Node)"
        [[ -n "$JOIN_URL" ]]   || ask JOIN_URL "Dashboard URL (e.g. https://panel.yourdomain.com)"
        [[ -n "$JOIN_TOKEN" ]] || ask JOIN_TOKEN "Join token"
        ask node_name "Name for this server (optional)" "$(hostname)"
        [[ -n "$node_name" ]] && NODE_ARGS+=(--name "$node_name")
        ask node_region "Region label (optional, e.g. eu-central)" ""
        [[ -n "$node_region" ]] && NODE_ARGS+=(--region "$node_region")
    fi
    exec 3<&-
fi
ROLE="${ROLE:-both}"

if [[ -n "$DOMAIN" ]]; then
    DOMAIN=$(clean_domain "$DOMAIN") || die "--domain needs a domain name, without a port or path."
    export WEBDEP_DOMAIN="$DOMAIN"
fi

if [[ "$ROLE" == "node" ]]; then
    [[ -n "$JOIN_URL" && -n "$JOIN_TOKEN" ]] || die "Node install needs --join <dashboard URL> and --token <token>. Get both from the dashboard: Cluster -> Add Node."
    NODE_ARGS=(--join "$JOIN_URL" --token "$JOIN_TOKEN" "${NODE_ARGS[@]}")
fi

say "Installing WebDep (${ROLE}) into ${INSTALL_DIR} from ${REPO}@${BRANCH}"

# Base tools: git to fetch, curl to download the release binary.
if ! command -v git >/dev/null 2>&1 || ! command -v curl >/dev/null 2>&1; then
    say "Installing git and curl..."
    if command -v apt-get >/dev/null 2>&1; then
        DEBIAN_FRONTEND=noninteractive apt-get update -y >/dev/null
        DEBIAN_FRONTEND=noninteractive apt-get install -y git curl ca-certificates >/dev/null
    elif command -v dnf >/dev/null 2>&1; then
        dnf install -y git curl ca-certificates >/dev/null
    elif command -v yum >/dev/null 2>&1; then
        yum install -y git curl ca-certificates >/dev/null
    else
        die "Could not install git/curl automatically. Install them, then run this command again."
    fi
fi

if [[ -d "${INSTALL_DIR}/.git" ]]; then
    say "Existing install found - updating code (data/ and .env are kept)..."
    # The project moved from ded-lmfao: never pull from the old name again.
    origin=$(git -C "$INSTALL_DIR" remote get-url origin 2>/dev/null || true)
    if [[ "${origin,,}" == *ded-lmfao/webdep* ]]; then
        git -C "$INSTALL_DIR" remote set-url origin "https://github.com/justnixx/WebDep.git" \
            || die "Could not point ${INSTALL_DIR} at justnixx/WebDep."
    fi
    git -C "$INSTALL_DIR" fetch --depth 1 origin "$BRANCH"
    git -C "$INSTALL_DIR" checkout -B "$BRANCH" FETCH_HEAD >/dev/null 2>&1 \
        || die "Could not update ${INSTALL_DIR} (local file changes?). Fix or move that folder, then retry."
elif [[ -e "$INSTALL_DIR" && -n "$(ls -A "$INSTALL_DIR" 2>/dev/null)" ]]; then
    die "${INSTALL_DIR} exists and is not a WebDep install. Choose another folder with --dir <path>."
else
    mkdir -p "$(dirname "$INSTALL_DIR")"
    git clone --depth 1 --branch "$BRANCH" "https://github.com/${REPO}.git" "$INSTALL_DIR"
fi

cd "$INSTALL_DIR"
export WEBDEP_REPO="$REPO"
[[ -z "$ADMIN_USER" ]] || save_login

case "$ROLE" in
    both) bash ./start.sh --service </dev/null ;;
    core) bash ./start.sh --service --core </dev/null ;;
    node) bash ./start.sh --service --node "${NODE_ARGS[@]}" </dev/null ;;
esac

echo ""
say "Installed in ${INSTALL_DIR}."
if [[ "$ROLE" != "node" ]]; then
    PORT=$(grep -E '^PORT=' .env 2>/dev/null | cut -d= -f2 | tr -d '[:space:]' || true)
    if [[ -n "$DOMAIN" && -f data/caddy/_panel.caddy ]]; then
        say "Open the dashboard:  https://${DOMAIN}"
    else
        # The panel refuses connections that are not encrypted. SSH encrypts this one.
        say "Open the dashboard:"
        say "  1. On your own computer, run and keep open:"
        say "     ssh -N -L ${PORT:-4600}:127.0.0.1:${PORT:-4600} ${SUDO_USER:-root}@${PANEL_IP:-<this-server-ip>}"
        say "  2. Open http://localhost:${PORT:-4600} there."
        say "To add a domain later: sudo bash ${INSTALL_DIR}/start.sh --service --domain panel.yourdomain.com"
    fi
if [[ "$PASS_MADE" == "1" ]]; then
        say "Username:  ${ADMIN_USER}"
        say "Password:  ${ADMIN_PASS}   (save it now, and change it in My Account)"
    elif [[ -n "$ADMIN_USER" ]]; then
        say "Sign in as '${ADMIN_USER}' with the password you chose."
    elif grep -qE "^ADMIN_PASSWORD=['\"]?[\$]argon2" .env 2>/dev/null; then
        say "Sign in as before. Your login was not changed."
    else
        # Readable until the first sign-in. It is not in the service's log: pairing makes it earlier.
        say "First-login password: sudo grep ^ADMIN_ ${INSTALL_DIR}/.env"
    fi
fi
say "Update later: run the same install command again."
}

main "$@"
