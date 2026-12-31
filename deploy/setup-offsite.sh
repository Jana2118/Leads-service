#!/usr/bin/env bash
# Connects S3-compatible storage for encrypted backups. Run again to change it.
# UNTESTED: written on Windows. Go through deploy/CHECKLIST.md first.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/common.sh"
need_root
need_setup

say "You need a storage bucket at another provider, and an access key for it."
read -r -p "Storage address (for example s3.eu-central-003.backblazeb2.com): " host
read -r -p "Bucket name: " bucket
read -r -p "Access key id: " key
read -r -s -p "Secret access key (hidden): " secret; echo
host=${host#https://}; host=${host%/}
[[ "$host" =~ ^[A-Za-z0-9.:-]+$ ]] || die "That storage address does not look right."
[[ "$bucket" =~ ^[a-z0-9.-]{3,63}$ ]] || die "That bucket name does not look right."
[ -n "$key" ] && [ -n "$secret" ] || die "Both keys are needed."

lock_warning
if [ -s "$OFFSITE/restic.pass" ]; then
  say "Keeping the restic password that is already on this server."
  pass=$(cat "$OFFSITE/restic.pass")
else
  read -r -s -p "Restic password, at least 16 characters (hidden): " pass; echo
  [ "${#pass}" -ge 16 ] || die "The password is too short."
  read -r -s -p "Type it again: " again; echo
  [ "$pass" = "$again" ] || die "The two passwords differ."
fi
read -r -p "Is the restic password saved in a second safe place? Type yes: " ok
[ "$ok" = yes ] || die "Save the password somewhere safe first. Nothing was changed."

umask 077
[ -f "$OFFSITE/restic.env" ] && cp "$OFFSITE/restic.env" "$OFFSITE/restic.env.old"
{
  printf 'RESTIC_REPOSITORY=%q\n' "s3:https://$host/$bucket/ileads"
  printf 'AWS_ACCESS_KEY_ID=%q\n' "$key"
  printf 'AWS_SECRET_ACCESS_KEY=%q\n' "$secret"
} > "$OFFSITE/restic.env"
printf '%s' "$pass" > "$OFFSITE/restic.pass"
chmod 600 "$OFFSITE/restic.env" "$OFFSITE/restic.pass"

if restic_for connection-check cat config >/dev/null 2>&1 || restic_for connection-check init; then
  rm -f "$OFFSITE/restic.env.old"
  say "Online storage works. Settings saved in $OFFSITE (root only)."
else
  if [ -f "$OFFSITE/restic.env.old" ]; then mv "$OFFSITE/restic.env.old" "$OFFSITE/restic.env"
  else rm -f "$OFFSITE/restic.env" "$OFFSITE/restic.pass"; fi
  die "Could not use that storage. Check the address, bucket, keys and password."
fi
say "Make a first backup now with: sudo bash $APP/bin/backup-all.sh"
