#!/usr/bin/env bash
# new-company.sh <short-name> <address>
# Adds one company. Running it again keeps the existing settings and data.
# UNTESTED: written on Windows. Go through deploy/CHECKLIST.md first.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/common.sh"
need_root
need_setup
[ $# -eq 2 ] || die "Usage: sudo bash new-company.sh <short-name> <address>"
name=$1
check_name "$name"
addr=${2,,}
addr=${addr#https://}
addr=${addr%/}
[[ "$addr" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$ ]] || die "Give an address such as portal.example.com."
[ -e "$APP/current/src/index.js" ] || die "Install the program first: sudo bash $APP/bin/update.sh <zip file>"

for other in $(companies); do
  if [ "$other" != "$name" ] && [ "$(env_get "$other" SITE_URL)" = "https://$addr" ]; then
    die "$addr is already used by $other."
  fi
done

env_file=$ETC/$name.env
if [ -f "$env_file" ]; then
  [ "$(env_get "$name" SITE_URL)" = "https://$addr" ] || die "$name already exists with $(env_get "$name" SITE_URL)."
  port=$(env_get "$name" PORT)
  say "Settings file $env_file already exists. Kept it (port $port)."
else
  used=" $(for c in $(companies); do env_get "$c" PORT; echo; done | tr '\n' ' ') "
  port=8100
  while [[ "$used" == *" $port "* ]] || [ -n "$(ss -Hltn "sport = :$port")" ]; do
    port=$((port + 1))
    [ "$port" -lt 9000 ] || die "No free port found."
  done
  verify=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')
  domain=${addr#*.}
  [[ "$domain" == *.* ]] || domain=$addr
  (
    umask 077
    cat > "$env_file" <<EOF
# Settings for $name. After a change: sudo systemctl restart ileads@$name
SITE_URL=https://$addr
PORT=$port
HOST=127.0.0.1
ALLOWED_IPS=any
TRUST_PROXY=127.0.0.1
COOKIE_SECURE=true
DATA_DIR=$DATA/$name
BACKUP_DIR=
PRIVACY_URL=

# Needed before the portal can start
EMAIL_API_KEY=
EMAIL_FROM="I Leads <no-reply@$domain>"

# WhatsApp. Can be filled in later.
WA_TOKEN=
WA_PHONE_NUMBER_ID=
WA_APP_SECRET=
WA_VERIFY_TOKEN=$verify
WA_API_VERSION=v27.0
WA_LANGUAGE=en
EOF
  )
  say "Made settings file $env_file with port $port and a random WA_VERIFY_TOKEN."
fi
chown "root:$SVC_USER" "$env_file"
chmod 640 "$env_file"

if [ -d "$DATA/$name" ]; then say "Data folder $DATA/$name already exists."; else say "Made data folder $DATA/$name."; fi
install -d -m 700 -o "$SVC_USER" -g "$SVC_USER" "$DATA/$name" "$DATA/$name/backups"

[ -e "$APP/live/$name" ] || point "$(readlink -f "$APP/current")" "$APP/live/$name"
systemctl daemon-reload
systemctl enable "ileads@$name" >/dev/null 2>&1
say "Service ileads@$name will start with the server and restart after a crash."

site=$CADDY_DIR/$name.caddy
[ -f "$site" ] && cp "$site" "$site.old"
cat > "$site" <<EOF
$addr {
	encode gzip
	reverse_proxy 127.0.0.1:$port
}
EOF
chmod 644 "$site"
if ! caddy_reload; then
  if [ -f "$site.old" ]; then mv "$site.old" "$site"; else rm -f "$site"; fi
  die "Caddy did not accept $addr."
fi
rm -f "$site.old"
say "Caddy serves https://$addr."
getent ahosts "$addr" >/dev/null || say "Note: $addr is not in DNS yet. Add the A record; Caddy keeps trying."

if [ -n "$(env_get "$name" EMAIL_API_KEY)" ]; then
  systemctl start "ileads@$name"
  if wait_healthy "$name" stale; then say "The portal is running."; else say "The portal did not start. See: sudo journalctl -u ileads@$name -n 30"; fi
fi

cat <<EOF

Fill in these lines:  sudo nano $env_file
  EMAIL_API_KEY=        your Resend key (needed)
  EMAIL_FROM=           now $(env_get "$name" EMAIL_FROM); the domain must be verified at Resend
  PRIVACY_URL=          the company's privacy page
  WA_TOKEN=             later, for WhatsApp
  WA_PHONE_NUMBER_ID=   later
  WA_APP_SECRET=        later

Then start it:        sudo systemctl restart ileads@$name
See the setup code:   sudo journalctl -u ileads@$name | grep "First setup code" | tail -n 1
Open:                 https://$addr
WhatsApp reports go to: https://$addr/api/whatsapp/webhook
EOF
