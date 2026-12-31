#!/usr/bin/env bash
# Prepares an Ubuntu LTS server for I Leads. Safe to run again.
# UNTESTED: written on Windows. Go through deploy/CHECKLIST.md first.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$HERE/common.sh"
need_root
export DEBIAN_FRONTEND=noninteractive

grep -qi '^ID=ubuntu' /etc/os-release || die "This script is for Ubuntu."

# ---------- Checks before anything changes ----------
sshd_bin=$(command -v sshd || echo /usr/sbin/sshd)
mkdir -p /run/sshd
ports=$("$sshd_bin" -T | awk '$1=="port"{print $2}' | sort -u | tr '\n' ' ')
[ "$ports" = "22 " ] || die "SSH uses port(s) $ports. The firewall opens only 22, so you would be locked out."

LOGIN_USER=${SUDO_USER:-root}
LOGIN_HOME=$(getent passwd "$LOGIN_USER" | cut -d: -f6)

# True only if this very session was opened with an SSH key.
came_with_key() {
  local pid=$$ line
  while [ "$pid" -gt 1 ]; do
    line=$(journalctl -q --no-pager -o cat _PID="$pid" 2>/dev/null | grep -E "^Accepted [a-z-]+ for $LOGIN_USER " | tail -n 1 || true)
    if [ -n "$line" ]; then
      case "$line" in "Accepted publickey "*) return 0 ;; *) return 1 ;; esac
    fi
    pid=$(ps -o ppid= -p "$pid" | tr -d ' ')
    [ -n "$pid" ] || return 1
  done
  return 1
}

# ---------- Packages ----------
say "Installing basic packages..."
apt-get update -q
apt-get install -y -q curl ca-certificates gnupg xz-utils libatomic1 unzip ufw unattended-upgrades restic sqlite3 debian-keyring debian-archive-keyring apt-transport-https

# ---------- User and folders ----------
if id "$SVC_USER" >/dev/null 2>&1; then
  say "User $SVC_USER already exists."
else
  useradd --system --user-group --home-dir "$DATA" --no-create-home --shell /usr/sbin/nologin "$SVC_USER"
  say "Made user $SVC_USER (no admin rights, cannot sign in)."
fi
install -d -m 755 -o root -g root "$APP" "$APP/releases" "$APP/live" "$APP/bin"
install -d -m 750 -o root -g "$SVC_USER" "$ETC"
install -d -m 711 -o root -g root "$DATA"
install -d -m 700 -o root -g root "$OFFSITE" "$FINAL"
install -d -m 755 -o root -g root "$CADDY_DIR"
say "Folders are ready: $APP, $ETC, $DATA."

# ---------- Node.js 26 ----------
if [ -x "$NODE" ] && [[ "$("$NODE" -v)" == v26.* ]]; then
  say "Node.js $("$NODE" -v) is already installed."
else
  case "$(uname -m)" in
    x86_64) arch=x64 ;;
    aarch64) arch=arm64 ;;
    *) die "Unknown processor type $(uname -m)." ;;
  esac
  tmp=$(mktemp -d)
  base=https://nodejs.org/dist/latest-v26.x
  curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt" || die "Could not download Node.js 26 from nodejs.org."
  file=$(awk '{print $2}' "$tmp/SHASUMS256.txt" | grep -E "^node-v26\.[0-9.]+-linux-$arch\.tar\.xz$" || true)
  [ -n "$file" ] || die "Node.js 26 was not found on nodejs.org."
  curl -fsSL "$base/$file" -o "$tmp/$file"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c -) || die "The Node.js download is damaged."
  mkdir -p /usr/local/lib/nodejs
  tar -xJf "$tmp/$file" -C /usr/local/lib/nodejs --no-same-owner
  dir=/usr/local/lib/nodejs/${file%.tar.xz}
  chmod -R a+rX "$dir"
  for b in node npm npx; do ln -sfn "$dir/bin/$b" "/usr/local/bin/$b"; done
  rm -rf "$tmp"
  say "Installed Node.js $("$NODE" -v)."
fi

# ---------- Caddy ----------
if command -v caddy >/dev/null; then
  say "Caddy is already installed."
else
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt -o /etc/apt/sources.list.d/caddy-stable.list
  chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q
  apt-get install -y -q caddy
  say "Installed Caddy."
fi
if ! grep -q "^import $CADDY_DIR/" /etc/caddy/Caddyfile; then
  cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.before-ileads"
  printf '# Managed by I Leads\nimport %s/*.caddy\n' "$CADDY_DIR" > /etc/caddy/Caddyfile
  say "Caddy now reads its sites from $CADDY_DIR (old file kept as Caddyfile.before-ileads)."
fi
systemctl enable --now caddy
caddy_reload || die "Caddy did not accept its settings."

# ---------- Service and daily backup ----------
cat > /etc/systemd/system/ileads@.service <<EOF
[Unit]
Description=I Leads portal for %i
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=0

[Service]
User=$SVC_USER
Group=$SVC_USER
EnvironmentFile=$ETC/%i.env
WorkingDirectory=$APP/live/%i
ExecStart=$NODE src/index.js
Restart=always
RestartSec=5
TimeoutStopSec=20
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$DATA/%i
ProtectKernelTunables=true
ProtectControlGroups=true
RestrictSUIDSGID=true

[Install]
WantedBy=multi-user.target
EOF

cat > /etc/systemd/system/ileads-backup.service <<EOF
[Unit]
Description=Daily I Leads backups
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/bin/bash $APP/bin/backup-all.sh
EOF

cat > /etc/systemd/system/ileads-backup.timer <<EOF
[Unit]
Description=Daily I Leads backups at 01:00 India time

[Timer]
OnCalendar=*-*-* 01:00:00 Asia/Kolkata
Persistent=true

[Install]
WantedBy=timers.target
EOF

install -d /etc/systemd/journald.conf.d
printf '[Journal]\nSystemMaxUse=500M\nMaxRetentionSec=30day\n' > /etc/systemd/journald.conf.d/ileads.conf
systemctl restart systemd-journald

if [ "$HERE" != "$APP/bin" ]; then
  install -m 755 "$HERE"/*.sh "$APP/bin/"
  install -m 644 "$HERE"/*.md "$APP/bin/" 2>/dev/null || true
fi
systemctl daemon-reload
systemctl enable --now ileads-backup.timer
say "Service template and daily backup at 01:00 India time are ready."
say "Scripts copied to $APP/bin."

# ---------- Automatic security updates ----------
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' > /etc/apt/apt.conf.d/20auto-upgrades
systemctl enable --now unattended-upgrades
say "Automatic security updates are on."

# ---------- Firewall ----------
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw allow 22/tcp >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null
say "Firewall is on. Only ports 22, 80 and 443 are open."
ufw status | grep ALLOW || true

# ---------- SSH: key only ----------
conf=/etc/ssh/sshd_config.d/00-ileads.conf
if ! grep -Eq '^[[:space:]]*Include[[:space:]]+/etc/ssh/sshd_config.d/' /etc/ssh/sshd_config; then
  say "SSH was left unchanged: /etc/ssh/sshd_config does not read sshd_config.d."
elif ! grep -Eq '(ssh-(ed25519|rsa)|ecdsa-sha2-|sk-)' "$LOGIN_HOME/.ssh/authorized_keys" 2>/dev/null; then
  say "SSH was left unchanged: $LOGIN_USER has no SSH key in $LOGIN_HOME/.ssh/authorized_keys."
  say "Add your key, sign in with it, and run this script again."
elif ! came_with_key; then
  say "SSH was left unchanged: this session was not opened with an SSH key."
  say "Sign out, sign in again with your SSH key, and run this script again."
else
  root_login=no
  [ "$LOGIN_USER" = root ] && root_login=prohibit-password
  [ -f "$conf" ] && cp "$conf" /root/ileads-sshd.bak || rm -f /root/ileads-sshd.bak
  cat > "$conf" <<EOF
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitEmptyPasswords no
PermitRootLogin $root_login
EOF
  if "$sshd_bin" -t && "$sshd_bin" -T | grep '^passwordauthentication no' >/dev/null; then
    systemctl reload ssh 2>/dev/null || systemctl restart ssh
    say "Your SSH key works. Password sign-in to the server is now off."
    say "Keep this window open and try signing in from a second window."
  else
    if [ -f /root/ileads-sshd.bak ]; then cp /root/ileads-sshd.bak "$conf"; else rm -f "$conf"; fi
    die "SSH did not accept the new settings. The old settings are back."
  fi
fi

say ""
say "Server setup finished."
say "Next: sudo bash $APP/bin/update.sh <zip file>"
say "Then: sudo bash $APP/bin/setup-offsite.sh"
lock_warning
