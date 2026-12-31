# Shared helpers for the I Leads scripts. UNTESTED: written on Windows.
# Go through deploy/CHECKLIST.md on an empty server first.

APP=/opt/ileads
ETC=/etc/ileads
DATA=/var/lib/ileads
FINAL=/var/backups/ileads
CADDY_DIR=/etc/caddy/ileads
OFFSITE=/etc/ileads/offsite
SVC_USER=ileads
NODE=/usr/local/bin/node

say() { printf '%s\n' "$*"; }
die() { printf 'STOPPED: %s\n' "$*" >&2; exit 1; }

need_root() { [ "$(id -u)" -eq 0 ] || die "Run this with sudo in front."; }
need_setup() { id "$SVC_USER" >/dev/null 2>&1 && [ -d "$ETC" ] || die "Run setup-server.sh first."; }

check_name() {
  [[ "${1:-}" =~ ^[a-z][a-z0-9-]{1,30}$ ]] || die "The short name must be 2 to 31 small letters, numbers or dashes, starting with a letter."
  [ "$1" != offsite ] || die "The name offsite is reserved."
}

companies() {
  local f
  for f in "$ETC"/*.env; do
    [ -e "$f" ] && basename "$f" .env
  done
  return 0
}

need_company() {
  check_name "${1:-}"
  [ -f "$ETC/$1.env" ] || die "There is no company called $1."
}

# Reads one value without running the file as a script.
env_get() {
  local v
  v=$(grep -E "^[[:space:]]*$2=" "$ETC/$1.env" | tail -n 1 | cut -d= -f2- || true)
  v="${v#\"}"; v="${v%\"}"; v="${v#\'}"; v="${v%\'}"
  printf '%s' "$v"
}

release_of() {
  if [ -e "$APP/live/$1" ]; then readlink -f "$APP/live/$1"; else readlink -f "$APP/current"; fi
}

point() { # point <target> <link>
  ln -sfn "$1" "$2.new"
  mv -Tf "$2.new" "$2"
}

# Runs a server command as the portal user with this company's settings.
run_as() {
  local name=$1; shift
  local rel
  rel=$(release_of "$name")
  systemd-run --quiet --wait --pipe --collect \
    --uid="$SVC_USER" --gid="$SVC_USER" \
    -p "EnvironmentFile=$ETC/$name.env" \
    -p "WorkingDirectory=$rel" \
    -p UMask=0077 \
    "$NODE" "$@"
}

health_code() {
  local port
  port=$(env_get "$1" PORT)
  curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:$port/api/health" || true
}

# wait_healthy <name> [allow-stale]
wait_healthy() {
  local name=$1 stale=${2:-} port code i
  port=$(env_get "$name" PORT)
  for i in $(seq 1 30); do
    sleep 1
    code=$(health_code "$name")
    if [ "$code" = 200 ]; then
      sleep 2
      [ "$(health_code "$name")" = 200 ] && systemctl is-active --quiet "ileads@$name" && return 0
    elif [ "$code" = 503 ] && [ -n "$stale" ]; then
      if curl -s --max-time 5 "http://127.0.0.1:$port/api/health" | grep '"resetByEmail"' >/dev/null \
        && curl -s -o /dev/null -f --max-time 5 "http://127.0.0.1:$port/"; then
        sleep 2
        systemctl is-active --quiet "ileads@$name" && return 0
      fi
    fi
  done
  return 1
}

backup_now() { # prints the backup file
  local out
  out=$(run_as "$1" src/backup.js --hold) || { printf '%s\n' "$out" >&2; return 1; }
  printf '%s\n' "${out#Backup saved: }"
}

caddy_reload() {
  caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || {
    caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile || true
    return 1
  }
  systemctl reload caddy
}

lock_warning() {
  cat <<'EOF'

!!! KEEP THE RESTIC PASSWORD IN A SECOND SAFE PLACE !!!
The copies in the online storage are locked with this password.
If this server is lost and you have no other copy of the password,
nobody can open the backups. Save it in a password manager now.
EOF
}

restic_for() {
  local name=$1; shift
  (
    set -a
    # shellcheck disable=SC1091
    . "$OFFSITE/restic.env"
    set +a
    export RESTIC_REPOSITORY="${RESTIC_REPOSITORY%/}/$name"
    export RESTIC_PASSWORD_FILE="$OFFSITE/restic.pass"
    export RESTIC_CACHE_DIR=/var/cache/ileads-restic
    restic "$@"
  )
}
