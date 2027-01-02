#!/usr/bin/env bash
set -e

cd "$(dirname "$0")"
APP_DIR="$(pwd)"

# On Linux WebDep always runs as root: only root can enforce CPU and memory limits and keep apps
# apart from each other. Started by another user, this script starts itself again through sudo.
if [[ "$(uname -s)" == "Linux" && "$(id -u)" -ne 0 ]]; then
    if ! command -v sudo >/dev/null 2>&1; then
        echo "[webdep] ERROR: WebDep must run as root. Sign in as root and run this again." >&2
        exit 1
    fi
    echo "[*] WebDep runs as root. Continuing with sudo..."
    # Settings given as environment variables go along (by name only, so no value shows in `ps`).
    keep=$(compgen -e | grep -E '^(WEBDEP_|DATABASE_URL$|DATA_DIR$|HOST$|PORT$)' | paste -sd, - || true)
    exec sudo ${keep:+"--preserve-env=${keep}"} bash "${APP_DIR}/start.sh" "$@"
fi

# The project moved from ded-lmfao/WebDep: never pull code or releases from the old name again.
if [[ -d .git ]] && command -v git >/dev/null 2>&1; then
    origin_url=$(git remote get-url origin 2>/dev/null || true)
    if [[ "${origin_url,,}" == *ded-lmfao/webdep* ]]; then
        git remote set-url origin "https://github.com/justnixx/WebDep.git" \
            || { echo "[webdep] ERROR: could not point this install at justnixx/WebDep." >&2; exit 1; }
    fi
fi
chmod +x "$APP_DIR/start.sh" 2>/dev/null || true

if [[ "$(id -u)" -eq 0 ]]; then
    SUDO=""
    HAS_PRIVS=1
elif command -v sudo >/dev/null 2>&1; then
    SUDO="sudo"
    HAS_PRIVS=1
else
    SUDO=""
    HAS_PRIVS=0
fi

# Package installs must never stop at a prompt: several run with output sent to /dev/null, so a
# debconf or needrestart dialog (e.g. "Pending kernel upgrade") would hang the installer invisibly.
# `env` passes the settings through sudo, which otherwise drops them.
apt_get() {
    $SUDO env DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a NEEDRESTART_SUSPEND=1 apt-get "$@"
}

echo "==================================================="
echo "     WebDep - Multi-Website Hosting Platform"
echo "==================================================="
echo ""

MODE="${1:-foreground}"
ROLE_MODE="standalone"
INSTALL_SERVICE=0
DAEMON_MODE=0
BUILD_FROM_SOURCE=0
JOIN_URL=""
JOIN_TOKEN=""
NODE_NAME=""
NODE_REGION=""
NODE_PUBLIC_IP=""
PANEL_DOMAIN="${WEBDEP_DOMAIN:-}"

for ((i=1; i<=$#; i++)); do
    arg="${!i}"
    case "$arg" in
        --core) ROLE_MODE="core" ;;
        --node) ROLE_MODE="node" ;;
        --service|service) INSTALL_SERVICE=1 ;;
        --daemon|-d|daemon|start) DAEMON_MODE=1 ;;
        --source|--build) BUILD_FROM_SOURCE=1 ;;
        --join) next=$((i+1)); JOIN_URL="${!next:-}"; i=$next ;;
        --token) next=$((i+1)); JOIN_TOKEN="${!next:-}"; i=$next ;;
        --name) next=$((i+1)); NODE_NAME="${!next:-}"; i=$next ;;
        --region) next=$((i+1)); NODE_REGION="${!next:-}"; i=$next ;;
        --public-ip) next=$((i+1)); NODE_PUBLIC_IP="${!next:-}"; i=$next ;;
        --domain) next=$((i+1)); PANEL_DOMAIN="${!next:-}"; i=$next ;;
    esac
done

# The domain goes into a file Caddy loads as configuration: nothing but a plain host name may pass.
if [[ -n "$PANEL_DOMAIN" && ! "$PANEL_DOMAIN" =~ ^([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$ ]]; then
    echo "[webdep] ERROR: '${PANEL_DOMAIN}' is not a domain name (expected something like panel.example.com)." >&2
    exit 1
fi

# Serves the panel itself on its own domain. The file sits with the site configs Caddy imports,
# so updates keep it and uninstall removes it.
configure_panel_domain() {
    local site="${APP_DIR}/data/caddy/_panel.caddy" port
    [[ -n "$PANEL_DOMAIN" ]] || return 0
    if [[ ! -f /etc/caddy/Caddyfile ]]; then
        echo "[!] Caddy is not set up, so ${PANEL_DOMAIN} was not configured. The panel stays on its port."
        return 0
    fi
    port=$(grep -E '^PORT=' .env 2>/dev/null | cut -d= -f2 | tr -d '[:space:]' || true)
    printf '%s {\n    reverse_proxy 127.0.0.1:%s\n}\n' "$PANEL_DOMAIN" "${port:-4600}" > "$site"
    chmod o+r "$site" 2>/dev/null || true
    if $SUDO systemctl reload caddy >/dev/null 2>&1; then
        echo "[+] Panel: https://${PANEL_DOMAIN} (point its DNS A record at this server)."
    else
        rm -f "$site"
        echo "[!] Caddy rejected ${PANEL_DOMAIN} (already used by a site?). The panel stays on its port."
    fi
}

if [[ "$MODE" == "--stop" || "$MODE" == "stop" ]]; then
    echo "[*] Stopping WebDep..."
    if command -v systemctl >/dev/null 2>&1; then
        for svc in webdep-node webdep-core webdep; do
            if systemctl is-active --quiet "$svc" 2>/dev/null; then
                $SUDO systemctl stop "$svc"
                echo "[+] Stopped systemd service '${svc}'."
            fi
        done
    fi
    pkill -f "target/release/webdep" 2>/dev/null || true
    echo "[+] WebDep stopped."
    exit 0
fi

# --- Running as root -----------------------------------------------------------------------------
# Earlier versions ran the services as the user who typed `sudo`. Everything below moves such an
# install to root once, and does nothing on an install that already runs as root.

SWITCHED_SERVICES=()

# The panel's data folder (DATA_DIR in .env, else data/).
data_dir() {
    local dir
    dir=$(grep -E '^DATA_DIR=' .env 2>/dev/null | tail -n1 | cut -d= -f2- | tr -d "\"'[:space:]" || true)
    dir="${dir:-data}"
    [[ "$dir" == /* ]] || dir="${APP_DIR}/${dir#./}"
    echo "$dir"
}

# The user a service really runs as (override files included). Empty when it is not installed.
unit_user() {
    local user
    [[ -f "/etc/systemd/system/$1.service" ]] || return 0
    user=$(systemctl show -p User --value "$1" 2>/dev/null || true)
    echo "${user:-root}"
}

# True when a service, or the panel's own database, still belongs to another user than root.
needs_root_switch() {
    local svc user owner
    for svc in webdep-core webdep-node webdep; do
        user=$(unit_user "$svc")
        if [[ -n "$user" && "$user" != "root" ]]; then return 0; fi
    done
    # PostgreSQL itself refuses to run as root: under a root panel its files belong to `postgres`.
    owner=$(stat -c %U "$(data_dir)/control-pg/pgdata" 2>/dev/null || true)
    [[ -n "$owner" && "$owner" != "root" && "$owner" != "postgres" ]]
}

is_database_process() {
    case "$(cat "/proc/$1/comm" 2>/dev/null)" in
        postgres|postmaster|redis-server|valkey-server|mariadbd|mysqld) return 0 ;;
    esac
    return 1
}

# The panel, its apps and its databases. They outlive the service (KillMode=process), so they are
# found by control group, by program folder, by the marker every app carries, and databases by
# their data folder.
webdep_pids() {
    local proc pid exe cwd data
    data=$(data_dir)
    {
        cat /sys/fs/cgroup/system.slice/webdep{,-core,-node}.service/cgroup.procs \
            /sys/fs/cgroup/systemd/system.slice/webdep{,-core,-node}.service/cgroup.procs \
            /sys/fs/cgroup/webdep/*/cgroup.procs 2>/dev/null || true
        for proc in /proc/[0-9]*; do
            pid="${proc#/proc/}"
            exe=$(readlink "$proc/exe" 2>/dev/null) || continue
            cwd=$(readlink "$proc/cwd" 2>/dev/null || true)
            if [[ "$exe" == "$APP_DIR"/* ]] \
                || { [[ "$cwd" == "$data"/* ]] && is_database_process "$pid"; } \
                || grep -qz '^WEBDEP_PROJECT_ID=' "$proc/environ" 2>/dev/null; then
                echo "$pid"
            fi
        done
    } | sort -un | grep -vxE "$$|${PPID}" || true
}

# Stops everything WebDep runs. Databases get up to 90 seconds to write their data and are never
# killed: when one does not stop, this fails and the caller leaves the install as it was.
stop_everything() {
    local pid pids parent left waited
    pids=$(webdep_pids)
    for pid in $pids; do
        case "$(cat "/proc/$pid/comm" 2>/dev/null)" in
            # INT makes PostgreSQL close its connections and stop; TERM would wait for the apps.
            # Only its main process gets it: that one stops the others in the right order.
            postgres|postmaster)
                parent=$(awk '/^PPid:/ { print $2 }' "/proc/$pid/status" 2>/dev/null || true)
                case "$(cat "/proc/${parent:-0}/comm" 2>/dev/null)" in
                    postgres|postmaster) ;;
                    *) kill -INT "$pid" 2>/dev/null || true ;;
                esac
                ;;
            *) kill -TERM "$pid" 2>/dev/null || true ;;
        esac
    done
    for ((waited=0; waited<90; waited++)); do
        left=0
        for pid in $(webdep_pids); do
            if is_database_process "$pid"; then left=1; fi
        done
        if [[ "$left" == "0" && "$waited" -ge 5 ]]; then break; fi
        sleep 1
    done
    [[ "$left" == "0" ]] || return 1
    # What is left are apps that ignore TERM and the log relays, which only stop on KILL.
    for pid in $(webdep_pids); do
        is_database_process "$pid" || kill -KILL "$pid" 2>/dev/null || true
    done
}

# The program and its settings belong to root, so no other user can change what runs as root.
# Takes the users they may belong to now; files of other users (apps, databases) are left alone.
own_program_files() {
    local old
    for old in "${SUDO_USER:-}" "$@"; do
        [[ -n "$old" && "$old" != "root" ]] || continue
        find "$APP_DIR" \( -path "${APP_DIR}/data" -o -path "$(data_dir)" \) -prune \
            -o -user "$old" -exec chown -h root:root {} + \
            || echo "[!] Some program files could not be given to root."
    done
}

# The panel's data goes to root. Databases and apps get their own folders back when they start. Git
# clones keep their owner on purpose: the panel deletes and clones again what root did not create,
# because an app could have put commands in there that would now run as root.
own_data_files() {
    local data
    data=$(data_dir)
    [[ -d "$data" ]] || return 0
    find "${data}/" -type d -name repo -exec test -d '{}/.git' \; -prune -o -exec chown -h root:root {} + \
        || echo "[!] Some data files could not be given to root."
}

start_switched_services() {
    local svc
    for svc in ${SWITCHED_SERVICES[@]+"${SWITCHED_SERVICES[@]}"}; do
        systemctl start "$svc" || true
    done
}

# Moves an install from another user to root, and starts the services that were running again.
switch_to_root() {
    [[ "$(uname -s)" == "Linux" ]] || return 0
    needs_root_switch || return 0
    if grep -q 'webdep' /proc/self/cgroup 2>/dev/null; then
        echo "[webdep] ERROR: run this from an SSH session, not from inside WebDep: it has to stop everything WebDep runs." >&2
        exit 1
    fi
    echo "[*] This install runs as another user. Switching it to root."
    echo "    Apps and databases stop now and start again with the panel."
    local svc unit owners=()
    for svc in webdep-node webdep-core webdep; do
        owners+=("$(unit_user "$svc")")
        if systemctl is-active --quiet "$svc" 2>/dev/null; then
            SWITCHED_SERVICES=("$svc" ${SWITCHED_SERVICES[@]+"${SWITCHED_SERVICES[@]}"})
        fi
        systemctl stop "$svc" 2>/dev/null || true
    done
    if ! stop_everything; then
        start_switched_services
        echo "[webdep] ERROR: a database did not stop within 90 seconds, so nothing was changed. WebDep was started again as before." >&2
        exit 1
    fi
    if ! id postgres >/dev/null 2>&1; then
        useradd --system --no-create-home --shell /usr/sbin/nologin postgres
    fi
    own_data_files
    own_program_files "${owners[@]}"
    for svc in webdep-core webdep-node webdep; do
        unit="/etc/systemd/system/${svc}.service"
        [[ -f "$unit" ]] || continue
        sed -i 's/^User=.*/User=root/' "$unit"
    done
    systemctl daemon-reload 2>/dev/null || true
    for svc in webdep-core webdep-node webdep; do
        [[ -n "$(unit_user "$svc")" && "$(unit_user "$svc")" != "root" ]] || continue
        # An override file sets another user: this one is read last and wins.
        mkdir -p "/etc/systemd/system/${svc}.service.d"
        printf '[Service]\nUser=root\n' > "/etc/systemd/system/${svc}.service.d/zz-webdep-root.conf"
        systemctl daemon-reload 2>/dev/null || true
    done
    start_switched_services
    echo "[+] WebDep now runs as root."
}

detect_repo_slug() {
    if [[ -n "${WEBDEP_REPO:-}" ]]; then
        echo "$WEBDEP_REPO"
        return 0
    fi
    local origin=""
    if command -v git >/dev/null 2>&1 && [[ -d ".git" ]]; then
        origin=$(git remote get-url origin 2>/dev/null || true)
    fi
    if [[ "$origin" =~ github\.com[:/]([^/]+/[^/.]+)(\.git)?$ ]]; then
        echo "${BASH_REMATCH[1]}"
        return 0
    fi
    echo "justnixx/WebDep"
}

install_release_binary() {
    local arch asset repo tmp_dir expected actual
    arch=$(uname -m)
    case "$arch" in
        x86_64|amd64) asset="webdep3-linux-x86_64.tar.gz" ;;
        aarch64|arm64) asset="webdep3-linux-aarch64.tar.gz" ;;
        *)
            echo "[!] Unsupported architecture '${arch}' for prebuilt release."
            return 1
            ;;
    esac

    if ! command -v curl >/dev/null 2>&1; then
        echo "[!] 'curl' is required to download GitHub Releases."
        return 1
    fi

    repo=$(detect_repo_slug)
    tmp_dir="data/tmp/release-$$"
    mkdir -p "$tmp_dir" target/release

    echo "[*] Downloading latest GitHub Release from ${repo} (${asset})..."
    if ! curl -fsSL --proto '=https' --tlsv1.2 --max-time 180 "https://github.com/${repo}/releases/latest/download/checksums.txt" -o "${tmp_dir}/checksums.txt" \
       || ! curl -fsSL --proto '=https' --tlsv1.2 --max-time 180 "https://github.com/${repo}/releases/latest/download/${asset}" -o "${tmp_dir}/${asset}"; then
        rm -rf "$tmp_dir"
        return 1
    fi

    if command -v sha256sum >/dev/null 2>&1; then
        expected=$(awk -v f="$asset" '{ gsub(/^\*/, "", $2); n=split($2, p, "/"); if (p[n]==f) { print tolower($1); exit } }' "${tmp_dir}/checksums.txt")
        actual=$(sha256sum "${tmp_dir}/${asset}" | awk '{ print tolower($1) }')
        if [[ -z "$expected" || "$expected" != "$actual" ]]; then
            echo "[!] SHA-256 verification failed (expected=${expected}, actual=${actual})."
            rm -rf "$tmp_dir"
            return 1
        fi
        echo "[+] SHA-256 verified: ${actual}"
    fi

    tar -xzf "${tmp_dir}/${asset}" -C "$tmp_dir"
    if [[ ! -f "${tmp_dir}/webdep" ]]; then
        echo "[!] Release archive did not contain 'webdep' binary."
        rm -rf "$tmp_dir"
        return 1
    fi

    chmod +x "${tmp_dir}/webdep"
    if ! "${tmp_dir}/webdep" --version; then
        echo "[!] Downloaded binary failed '--version' smoke check."
        rm -rf "$tmp_dir"
        return 1
    fi

    mv "${tmp_dir}/webdep" target/release/webdep.new
    if [[ -f "target/release/webdep" ]]; then
        mv target/release/webdep target/release/webdep.old
    fi
    mv target/release/webdep.new target/release/webdep
    rm -f target/release/webdep.old
    rm -rf "$tmp_dir"
    chmod +x target/release/webdep
    return 0
}

if [[ "$MODE" == "--update" || "$MODE" == "update" ]]; then
    echo "[*] Updating WebDep..."
    echo "[*] Preserving data/ directory and .env secrets..."
    if [[ -f ".env" ]]; then
        cp .env .env.update-bak 2>/dev/null || true
    fi

    if [[ "${2:-}" == "--source" ]]; then
        BRANCH=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "main")
        [[ "$BRANCH" == "HEAD" || -z "$BRANCH" ]] && BRANCH="main"
        echo "[*] Fetching latest commits from origin/${BRANCH}..."
        git fetch origin "$BRANCH"
        git reset --hard "origin/${BRANCH}"
        [[ -f "$HOME/.cargo/env" ]] && source "$HOME/.cargo/env"
        mv target/release/webdep target/release/webdep.old 2>/dev/null || true
        echo "[*] Compiling release binary (Low-RAM: CARGO_BUILD_JOBS=1)..."
        CARGO_BUILD_JOBS=1 cargo build --release
        rm -f target/release/webdep.old 2>/dev/null || true
        chmod +x target/release/webdep
    else
        install_release_binary
    fi

    if [[ -f ".env.update-bak" && ! -f ".env" ]]; then
        cp .env.update-bak .env
    fi
    rm -f .env.update-bak 2>/dev/null || true

    switch_to_root
    own_program_files
    rm -f /etc/sudoers.d/webdep-firewall

    restarted_any=0
    if command -v systemctl >/dev/null 2>&1; then
        for svc in webdep-core webdep-node webdep; do
            unit="/etc/systemd/system/${svc}.service"
            if [[ -f "$unit" ]] && ! grep -q "KillMode=process" "$unit" 2>/dev/null; then
                $SUDO sed -i '/RestartSec=/a KillMode=process' "$unit" 2>/dev/null || true
                $SUDO systemctl daemon-reload 2>/dev/null || true
            fi
            if systemctl is-active --quiet "$svc" 2>/dev/null || systemctl is-enabled --quiet "$svc" 2>/dev/null; then
                echo "[*] Restarting systemd service '${svc}'..."
                $SUDO systemctl restart "$svc" || systemctl restart "$svc"
                restarted_any=1
            fi
        done
    fi
    if [[ "$restarted_any" == "1" ]]; then
        echo "[+] WebDep successfully updated and restarted!"
    else
        echo "[+] WebDep updated to latest release. Run './start.sh' or './start.sh --service' to start."
    fi
    exit 0
fi

# Ensure .env exists and binds to 0.0.0.0 for VPS access
if [[ ! -f ".env" ]]; then
    cp .env.example .env 2>/dev/null || true
fi
if grep -q "^HOST=127.0.0.1" .env 2>/dev/null; then
    sed -i 's/^HOST=127.0.0.1/HOST=0.0.0.0/' .env
fi

# Build from local source when --source/--build is requested, when running on a non-main branch,
# or fall back to source if prebuilt GitHub Release is missing/unavailable.
if [[ "$BUILD_FROM_SOURCE" != "1" ]] && command -v git >/dev/null 2>&1 && [[ -d ".git" ]]; then
    CUR_BRANCH=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)
    if [[ -n "$CUR_BRANCH" && "$CUR_BRANCH" != "main" && "$CUR_BRANCH" != "master" && "$CUR_BRANCH" != "HEAD" && "${WEBDEP_FORCE_RELEASE:-0}" != "1" ]]; then
        echo "[*] Branch '${CUR_BRANCH}' detected: building from branch source instead of main GitHub Release..."
        BUILD_FROM_SOURCE=1
    fi
fi
# An existing binary is reused only if it matches the checked-out code's version. Otherwise a re-run
# of the installer after `git pull` would keep an older binary,
# which does not understand newer flags such as --pair-local and would just start serving in the foreground.
NEED_BINARY=0
if [[ ! -f "target/release/webdep" ]]; then
    NEED_BINARY=1
elif [[ "$BUILD_FROM_SOURCE" != "1" ]]; then
    WANT_VER=$(tr -d '\r' < Cargo.toml | awk '/^\[package\]/{p=1;next} /^\[/{p=0} p && /^version[[:space:]]*=/{gsub(/"/,"",$3); print $3; exit}')
    HAVE_VER=$(timeout 10 ./target/release/webdep --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n1 || true)
    if [[ -n "$WANT_VER" && "$HAVE_VER" != "$WANT_VER" ]]; then
        echo "[*] Installed binary is ${HAVE_VER:-unknown}, code is ${WANT_VER}: fetching the matching release binary..."
        NEED_BINARY=1
    fi
fi
if [[ "$BUILD_FROM_SOURCE" == "1" || "$NEED_BINARY" == "1" ]]; then
    if [[ "$BUILD_FROM_SOURCE" == "1" ]] || ! install_release_binary; then
        if [[ "$BUILD_FROM_SOURCE" == "1" ]]; then
            echo "[*] --source requested: building release binary from local source code..."
        else
            echo "[*] Prebuilt release unavailable; falling back to local Cargo compilation..."
        fi
        [[ -f "$HOME/.cargo/env" ]] && source "$HOME/.cargo/env"
        if [[ -n "${SUDO_USER:-}" ]]; then
            SUDO_HOME=$(eval echo "~${SUDO_USER}")
            [[ -f "${SUDO_HOME}/.cargo/env" ]] && source "${SUDO_HOME}/.cargo/env"
        fi
        if ! command -v cargo >/dev/null 2>&1; then
            echo "[*] Rust (cargo) not found. Installing build essentials & Rust toolchain..."
            if command -v apt-get >/dev/null 2>&1; then
                apt_get update -y && apt_get install -y curl build-essential pkg-config libssl-dev git
            elif command -v dnf >/dev/null 2>&1; then
                $SUDO dnf install -y curl gcc make pkgconfig openssl-devel git
            fi
            curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
            # shellcheck disable=SC1090
            source "$HOME/.cargo/env"
        fi
        echo "[*] Compiling optimized Linux release binary (target/release/webdep)..."
        [[ -f "$HOME/.cargo/env" ]] && source "$HOME/.cargo/env"
        CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-1}" cargo build --release
    fi
fi

chmod +x target/release/webdep
mkdir -p data/logs data/caddy data/control-pg

# Ensure local PostgreSQL binaries exist for zero-config control-plane PG (unless DATABASE_URL is explicitly provided)
if [[ -z "${DATABASE_URL:-}" ]] && ! grep -q "^DATABASE_URL=" .env 2>/dev/null; then
    if ! command -v pg_ctl >/dev/null 2>&1 && ! ls /usr/lib/postgresql/*/bin/pg_ctl >/dev/null 2>&1; then
        echo "[*] PostgreSQL server binaries not found. Installing postgresql for zero-config control DB..."
        if command -v apt-get >/dev/null 2>&1; then
            apt_get update -y && apt_get install -y postgresql postgresql-client
        elif command -v dnf >/dev/null 2>&1; then
            $SUDO dnf install -y postgresql-server postgresql
        fi
    fi
fi

# Low-memory allocator tuning for Linux glibc (eliminates multi-arena RAM bloat)
export MALLOC_ARENA_MAX=2
export MALLOC_TRIM_THRESHOLD_=65536

PORT=$(grep -E '^PORT=' .env 2>/dev/null | cut -d'=' -f2 | tr -d '[:space:]')
PORT="${PORT:-4600}"
PUBLIC_IP=$(curl -s --max-time 2 https://api.ipify.org || hostname -I 2>/dev/null | awk '{print $1}' || echo "127.0.0.1")

# Automatically configure UFW & iptables firewall rules so ports are open out-of-the-box
# Who signs in over SSH (only for the tunnel commands shown below). The services run as root.
LOGIN_USER="${SUDO_USER:-$(whoami)}"

# write_unit <name> <description> <exec flag> <After=> [Wants=]
write_unit() {
    local name="$1" desc="$2" flag="$3" after="$4" wants="${5:-}"
    local wants_line=""
    [[ -n "$wants" ]] && wants_line="Wants=${wants}"
    $SUDO tee "/etc/systemd/system/${name}.service" >/dev/null <<EOF
[Unit]
Description=${desc}
After=${after}
${wants_line}

[Service]
Type=simple
User=root
WorkingDirectory=${APP_DIR}
ExecStart=${APP_DIR}/target/release/webdep ${flag}
Restart=always
RestartSec=3
KillMode=process
Environment=RUST_LOG=webdep=info
Environment="PATH=/usr/local/sbin:/usr/local/bin:/root/.cargo/bin:/usr/sbin:/usr/bin:/sbin:/bin"
Environment="MALLOC_ARENA_MAX=2"
Environment="MALLOC_TRIM_THRESHOLD_=65536"

[Install]
WantedBy=multi-user.target
EOF
}

print_panel_info() {
    echo "    - Panel Address:       ${PUBLIC_IP}:${PORT}"
    echo "    - Localhost:           127.0.0.1:${PORT}"
    if [[ "${PUBLIC_IP}" != "127.0.0.1" ]]; then
        echo "    - Secure SSH Tunnel:   ssh -N -L ${PORT}:127.0.0.1:${PORT} ${LOGIN_USER}@${PUBLIC_IP}"
        echo "                           (Recommended: enables encrypted transit & browser Passkey authentication)"
    fi
}

# Caddy serves every site domain on 80/443 with automatic HTTPS. Installs the official package when
# Caddy is missing. Never fails the installer: the panel still works on its own port without it.
install_caddy_package() {
    if command -v apt-get >/dev/null 2>&1; then
        local base="https://dl.cloudsmith.io/public/caddy/stable"
        local keyring="/usr/share/keyrings/caddy-stable-archive-keyring.gpg"
        local list="/etc/apt/sources.list.d/caddy-stable.list"
        local tmp ok=0
        tmp=$(mktemp -d) || return 1
        if apt_get update -y >/dev/null 2>&1 \
            && apt_get install -y curl ca-certificates gnupg >/dev/null 2>&1 \
            && curl -fsSL --proto '=https' --tlsv1.2 --max-time 60 "${base}/gpg.key" -o "${tmp}/key" \
            && curl -fsSL --proto '=https' --tlsv1.2 --max-time 60 "${base}/debian.deb.txt" -o "${tmp}/list" \
            && gpg --batch --yes --dearmor -o "${tmp}/keyring" "${tmp}/key" \
            && $SUDO install -m 0644 "${tmp}/keyring" "$keyring" \
            && $SUDO install -m 0644 "${tmp}/list" "$list" \
            && apt_get update -y >/dev/null 2>&1 \
            && apt_get install -y caddy >/dev/null 2>&1; then
            ok=1
        else
            # A half-added repository would break every later 'apt-get update' on this server.
            $SUDO rm -f "$list" "$keyring"
        fi
        rm -rf "$tmp"
        [[ "$ok" == "1" ]]
    elif command -v dnf >/dev/null 2>&1; then
        { $SUDO dnf install -y dnf5-plugins >/dev/null 2>&1 || $SUDO dnf install -y dnf-plugins-core >/dev/null 2>&1; } \
            && $SUDO dnf copr enable -y @caddy/caddy >/dev/null 2>&1 \
            && $SUDO dnf install -y caddy >/dev/null 2>&1
    else
        return 1
    fi
}

ensure_caddy() {
    command -v caddy >/dev/null 2>&1 && return 0
    # Another web server (nginx, Apache, a container) owns the ports: Caddy could not start beside it.
    if command -v ss >/dev/null 2>&1 && [[ -n "$(ss -Htln '( sport = :80 or sport = :443 )' 2>/dev/null)" ]]; then
        echo "[!] Port 80 or 443 is already used by another program, so Caddy was not installed."
        echo "    Site domains need Caddy. Free those ports, then run the installer again."
        return 0
    fi
    echo "[*] Installing Caddy (serves your domains with automatic HTTPS)..."
    if install_caddy_package && $SUDO systemctl enable --now caddy >/dev/null 2>&1; then
        echo "[+] Caddy is running on port 80."
    else
        echo "[!] Caddy could not be installed or started. Site domains will not work until it runs."
        echo "    Install it from https://caddyserver.com/docs/install, then run the installer again."
    fi
}

if [[ "$HAS_PRIVS" == "1" ]]; then
    echo "[*] Configuring automatic firewall rules (UFW & iptables)..."
    if ! command -v ufw >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
        apt_get update -y >/dev/null 2>&1 && apt_get install -y ufw >/dev/null 2>&1 || true
    fi
    P2P_PORT="${WEBDEP_NODE_P2P_PORT:-4601}"
    if command -v ufw >/dev/null 2>&1; then
        $SUDO ufw allow OpenSSH >/dev/null 2>&1 || $SUDO ufw allow 22/tcp >/dev/null 2>&1 || true
        $SUDO ufw allow 80/tcp >/dev/null 2>&1 || true
        $SUDO ufw allow 443/tcp >/dev/null 2>&1 || true
        $SUDO ufw allow 51820/udp >/dev/null 2>&1 || true
        $SUDO ufw allow "${PORT}/tcp" >/dev/null 2>&1 || true
        # Apps move between servers over WireGuard only, which has its own rule. Older versions
        # opened this port to everyone.
        $SUDO ufw delete allow "${P2P_PORT}/tcp" >/dev/null 2>&1 || true
        $SUDO ufw --force enable >/dev/null 2>&1 || true
    fi
    if ! command -v wg >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
        echo "[*] Installing wireguard-tools for encrypted multi-node P2P mesh..."
        apt_get update -y >/dev/null 2>&1 && apt_get install -y wireguard-tools >/dev/null 2>&1 || true
    fi
    if command -v iptables >/dev/null 2>&1; then
        for p in 80 443 "${PORT}"; do
            $SUDO iptables -C INPUT -p tcp --dport "$p" -m conntrack --ctstate NEW -j ACCEPT 2>/dev/null || \
                $SUDO iptables -I INPUT 1 -p tcp --dport "$p" -m conntrack --ctstate NEW -j ACCEPT 2>/dev/null || true
        done
    fi
    # Earlier versions let the service user run some commands as root without a password.
    rm -f /etc/sudoers.d/webdep-firewall
    ensure_caddy
    # A system Caddy (systemd unit) reads only /etc/caddy/Caddyfile, but the panel writes each
    # site to data/caddy/<slug>.caddy and reloads that unit. Import those files so panel domains go live.
    if [[ -f /etc/caddy/Caddyfile ]]; then
        CADDY_IMPORT="import ${APP_DIR}/data/caddy/*.caddy"
        # Skip when the file already imports anything from data/caddy (e.g. the master Caddyfile).
        if ! $SUDO grep -qF "${APP_DIR}/data/caddy/" /etc/caddy/Caddyfile; then
            echo "[*] Linking WebDep site configs into /etc/caddy/Caddyfile..."
            printf '\n# WebDep panel sites\n%s\n' "$CADDY_IMPORT" | $SUDO tee -a /etc/caddy/Caddyfile >/dev/null
        fi
        # The caddy user must be able to reach and read the generated site files.
        $SUDO chmod o+x "${APP_DIR}" "${APP_DIR}/data" 2>/dev/null || true
        $SUDO chmod -R o+rX "${APP_DIR}/data/caddy" 2>/dev/null || true
        $SUDO systemctl reload caddy >/dev/null 2>&1 || true
    fi
    if [[ "$ROLE_MODE" != "node" ]]; then
        configure_panel_domain
    fi
fi

switch_to_root

if [[ "$ROLE_MODE" == "node" ]]; then
    if [[ -n "$JOIN_URL" ]]; then
        echo "[*] Enrolling Web-Node into Web-Core (${JOIN_URL})..."
        ENROLL_ARGS=(--node --join "$JOIN_URL" --token "$JOIN_TOKEN" --enroll-only)
        [[ -n "$NODE_NAME" ]] && ENROLL_ARGS+=(--name "$NODE_NAME")
        [[ -n "$NODE_REGION" ]] && ENROLL_ARGS+=(--region "$NODE_REGION")
        [[ -n "$NODE_PUBLIC_IP" ]] && ENROLL_ARGS+=(--public-ip "$NODE_PUBLIC_IP")
        ./target/release/webdep "${ENROLL_ARGS[@]}"
    fi
    if [[ "$INSTALL_SERVICE" == "1" ]]; then
        if [[ "$HAS_PRIVS" != "1" ]]; then
            echo "[!] Installing systemd services requires root privileges or 'sudo'."
            exit 1
        fi
        echo "[*] Installing systemd service (/etc/systemd/system/webdep-node.service)..."
        own_program_files
        write_unit webdep-node "WebDep Web-Node Execution & Mesh Agent" --node network-online.target network-online.target
        $SUDO systemctl daemon-reload
        $SUDO systemctl enable webdep-node
        $SUDO systemctl restart webdep-node
        echo "[+] Web-Node agent active via systemd ('webdep-node'). Logs: sudo journalctl -u webdep-node -f"
        exit 0
    fi
    exec ./target/release/webdep --node
fi

if [[ "$INSTALL_SERVICE" == "1" ]]; then
    if [[ "$HAS_PRIVS" != "1" ]]; then
        echo "[!] Installing systemd services requires root privileges or 'sudo'."
        exit 1
    fi

    if [[ "$ROLE_MODE" == "core" ]]; then
        echo "[*] Installing dashboard-only Web-Core systemd service..."
        # A dashboard-only host must not keep a local Web-Node from an earlier Core+Node install.
        $SUDO systemctl disable --now webdep-node 2>/dev/null || true
        own_program_files
        write_unit webdep-core "WebDep Web-Core Control Plane" --core network.target
        $SUDO systemctl daemon-reload
        $SUDO systemctl enable webdep-core
        $SUDO systemctl restart webdep-core
        echo ""
        echo "[+] Web-Core (dashboard only) is now running 24/7 via systemd!"
        print_panel_info
        echo "    - Core Status / Logs:  sudo systemctl status webdep-core  |  sudo journalctl -u webdep-core -f"
        exit 0
    fi

    echo "[*] Installing Web-Core + paired local Web-Node systemd services..."
    ./target/release/webdep --pair-local
    own_program_files
    write_unit webdep-core "WebDep Web-Core Control Plane" --core network.target
    write_unit webdep-node "WebDep Local Web-Node Execution & Mesh Agent" --node "network.target webdep-core.service" webdep-core.service

    $SUDO systemctl daemon-reload
    $SUDO systemctl enable webdep-core webdep-node
    $SUDO systemctl restart webdep-core
    sleep 1
    $SUDO systemctl restart webdep-node
    echo ""
    echo "[+] Web-Core & Web-Node are now running 24/7 via systemd!"
    print_panel_info
    echo "    - Core Status / Logs:  sudo systemctl status webdep-core  |  sudo journalctl -u webdep-core -f"
    echo "    - Node Status / Logs:  sudo systemctl status webdep-node  |  sudo journalctl -u webdep-node -f"
    exit 0
fi

if [[ ${#SWITCHED_SERVICES[@]} -gt 0 ]]; then
    echo "[+] WebDep runs as a service here and is started again. Nothing else to start."
    exit 0
fi

CORE_FLAG=()
[[ "$ROLE_MODE" == "core" ]] && CORE_FLAG=(--core)

if [[ "$DAEMON_MODE" == "1" ]]; then
    pkill -f "target/release/webdep" 2>/dev/null || true
    nohup ./target/release/webdep "${CORE_FLAG[@]}" > data/logs/webdep-server.log 2>&1 &
    PID=$!
    echo "[+] WebDep started in background (PID: ${PID})"
    echo "    - Panel Address:       ${PUBLIC_IP}:${PORT}"
    echo "    - Localhost:           127.0.0.1:${PORT}"
    if [[ "${PUBLIC_IP}" != "127.0.0.1" ]]; then
        echo "    - Secure SSH Tunnel:   ssh -N -L ${PORT}:127.0.0.1:${PORT} ${LOGIN_USER}@${PUBLIC_IP}"
        echo "                           (Recommended: enables encrypted transit & browser Passkey authentication)"
    fi
    echo "    - Log file:            data/logs/webdep-server.log"
    echo "    - Stop cmd:            ./start.sh --stop"
    exit 0
fi

echo "[*] Starting WebDep server on ${PUBLIC_IP}:${PORT} (0.0.0.0:${PORT})"
echo "[*] Localhost: 127.0.0.1:${PORT}"
if [[ "${PUBLIC_IP}" != "127.0.0.1" ]]; then
    echo "[!] From another computer the panel only opens encrypted: through a domain with HTTPS, or an SSH tunnel:"
    echo "    ssh -N -L ${PORT}:127.0.0.1:${PORT} ${LOGIN_USER}@${PUBLIC_IP}"
fi
echo "[*] PostgreSQL Control DB: data/control-pg/ (override via DATABASE_URL)"
echo "[*] Tip: Run './start.sh -d' for background mode or './start.sh --service' for 24/7 systemd auto-start."
echo ""

exec ./target/release/webdep "${CORE_FLAG[@]}"
