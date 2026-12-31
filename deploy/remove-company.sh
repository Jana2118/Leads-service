#!/usr/bin/env bash
# remove-company.sh <short-name>
# Removes one company after a last backup. Other companies are not touched.
# UNTESTED: written on Windows. Go through deploy/CHECKLIST.md first.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/common.sh"
need_root
need_setup
[ $# -eq 1 ] || die "Usage: sudo bash remove-company.sh <short-name>"
name=$1
check_name "$name"

if [ ! -f "$ETC/$name.env" ] && [ ! -d "$DATA/$name" ] && [ ! -f "$CADDY_DIR/$name.caddy" ]; then
  say "There is no company called $name. Nothing to remove."
  exit 0
fi

last=""
take_last() {
  local f
  f=$(backup_now "$name") || {
    [ "${was:-no}" = yes ] && systemctl start "ileads@$name"
    die "The last backup failed. Nothing was removed."
  }
  [ -n "$last" ] && rm -f "$last"
  last=$FINAL/$name-$(date +%Y%m%d-%H%M%S).db
  install -m 600 -o root -g root "$f" "$last"
  say "Last backup saved: $last"
}

has_db=no
[ -f "$ETC/$name.env" ] && [ -f "$DATA/$name/ileads.db" ] && has_db=yes
if [ "$has_db" = yes ]; then take_last; else say "No database found, so there is nothing to back up."; fi

say ""
say "This deletes the settings, data, logs and daily backups of $name."
read -r -p "Type $name again to confirm: " typed
if [ "$typed" != "$name" ]; then
  [ -n "$last" ] && rm -f "$last"
  die "The name did not match. Nothing was removed."
fi

was=no
systemctl is-active --quiet "ileads@$name" && was=yes
systemctl stop "ileads@$name" 2>/dev/null || true
if [ "$has_db" = yes ] && [ "$was" = yes ]; then take_last; fi
systemctl disable "ileads@$name" >/dev/null 2>&1 || true
systemctl reset-failed "ileads@$name" >/dev/null 2>&1 || true
say "Stopped and removed service ileads@$name."

rm -f "$CADDY_DIR/$name.caddy"
caddy_reload || say "Warning: Caddy could not reload."
say "Removed the Caddy entry."

rm -rf "${DATA:?}/$name"
rm -f "$ETC/$name.env" "$APP/live/$name"
say "Removed the data folder and settings of $name."

if [ -n "$last" ]; then
  say ""
  say "Give this file to the company, then delete it: $last"
  say "  sudo rm $last"
fi
if [ -f "$OFFSITE/restic.env" ]; then
  say "Encrypted copies of $name are still in the online storage."
  say "Delete the folder '$name' in your storage bucket when they are no longer needed."
fi
