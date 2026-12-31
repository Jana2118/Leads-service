#!/usr/bin/env bash
# update.sh <zip>
# Installs a new version next to the old one and moves one company at a time.
# UNTESTED: written on Windows. Go through deploy/CHECKLIST.md first.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/common.sh"
need_root
need_setup
[ $# -eq 1 ] && [ -f "$1" ] || die "Usage: sudo bash update.sh <zip file>"
zipfile=$(readlink -f "$1")

exec 9>/run/ileads-update.lock
flock -n 9 || die "Another update or backup is running."

id=$(sha256sum "$zipfile" | cut -c1-12)
rel=$APP/releases/$id
list=$(unzip -Z1 "$zipfile") || die "That is not a zip file."
if grep -E '(^/|(^|/)\.\.(/|$))' >/dev/null <<<"$list"; then die "The zip holds unsafe file names."; fi
for need in src/index.js public/index.html package-lock.json; do
  grep -x "$need" >/dev/null <<<"$list" || die "The zip is missing $need. Make it with: npm run package"
done

# 1. Back up everyone first.
for c in $(companies); do
  if [ -f "$DATA/$c/ileads.db" ]; then
    f=$(backup_now "$c") || die "Backup of $c failed. Nothing was changed."
    say "Backed up $c: $f"
  else
    say "$c has no database yet. Skipped its backup."
  fi
done

# 2. Install next to the old version.
if [ -f "$rel/.ready" ]; then
  say "This version is already installed in $rel."
else
  rm -rf "$rel"
  mkdir -p "$rel"
  unzip -q "$zipfile" -d "$rel"
  (cd "$rel" && /usr/local/bin/npm ci --omit=dev --ignore-scripts --no-audit --no-fund) || { rm -rf "$rel"; die "Installing packages failed. Nothing was changed."; }
  touch "$rel/.ready"
  chown -R root:root "$rel"
  chmod -R u=rwX,go=rX "$rel"
  chmod 755 "$rel"/deploy/*.sh
  say "Installed the new version in $rel."
fi

old_current=$(readlink -f "$APP/current" || true)

migrations() { sqlite3 "$1" 'SELECT COALESCE(MAX(id),0) FROM schema_migrations'; }

put_back() { # put_back <name> <old release> <copy> <was running>
  local c=$1 old=$2 copy=$3 was=$4 db=$DATA/$1/ileads.db
  systemctl stop "ileads@$c" || true
  if [ -n "$copy" ] && [ -f "$db" ]; then
    local before after
    before=$(migrations "$copy")
    after=$(migrations "$db" 2>/dev/null || echo broken)
    if [ "$before" != "$after" ]; then
      cp "$db" "$DATA/$c/backups/failed-update-$(date +%Y%m%d-%H%M%S).db"
      chown "$SVC_USER:$SVC_USER" "$DATA/$c/backups/"failed-update-*.db
      rm -f "$db" "$db-wal" "$db-shm"
      install -m 600 -o "$SVC_USER" -g "$SVC_USER" "$copy" "$db"
      say "Put back the database of $c from before the update."
    fi
  fi
  point "$old" "$APP/live/$c"
  if [ "$was" = yes ]; then
    systemctl restart "ileads@$c" || true
    if wait_healthy "$c" stale; then say "$c is running on the old version again."
    else say "$c did not come back on the old version. See: sudo journalctl -u ileads@$c -n 50"; fi
  fi
}

# 3. One company at a time.
for c in $(companies); do
  old=$(release_of "$c")
  was=no
  if systemctl is-active --quiet "ileads@$c" || systemctl is-failed --quiet "ileads@$c" \
    || [ "$(systemctl show -p ActiveState --value "ileads@$c")" = activating ]; then was=yes; fi

  if [ "$old" = "$rel" ]; then
    say "$c already uses this version."
    continue
  fi
  if [ "$was" = no ]; then
    point "$rel" "$APP/live/$c"
    say "$c is stopped. It will use the new version when it starts."
    continue
  fi

  stale=""
  if [ "$(health_code "$c")" = 503 ]; then
    stale=stale
    say "Warning: $c already reported a problem (often a missing backup). Checking only that it answers."
  fi

  say "Updating $c..."
  systemctl stop "ileads@$c"
  copy=""
  if [ -f "$DATA/$c/ileads.db" ]; then
    copy=$(backup_now "$c") || { systemctl start "ileads@$c"; die "Backup of $c failed. Stopped here."; }
  fi
  point "$rel" "$APP/live/$c"
  systemctl restart "ileads@$c" || true
  if wait_healthy "$c" "$stale"; then
    say "$c is healthy on the new version."
  else
    say "$c failed its health check. Last log lines:"
    journalctl -u "ileads@$c" -n 20 --no-pager || true
    put_back "$c" "$old" "$copy" "$was"
    die "The update stopped at $c. Companies after it were not touched."
  fi
done

point "$rel" "$APP/current"
# Replace by renaming, so a script that is still running keeps its old copy.
for s in "$rel"/deploy/*.sh; do
  install -m 755 "$s" "$APP/bin/.new"
  mv -f "$APP/bin/.new" "$APP/bin/$(basename "$s")"
done
install -m 644 "$rel"/deploy/*.md "$APP/bin/" 2>/dev/null || true
[ -n "$old_current" ] && [ -d "$old_current" ] && [ "$old_current" != "$rel" ] && point "$old_current" "$APP/previous"

# Keep the newest five versions and any still in use.
keep=" $(readlink -f "$APP/current") $(readlink -f "$APP/previous" || true) $(for c in $(companies); do readlink -f "$APP/live/$c"; done | tr '\n' ' ') "
for d in $(ls -1dt "$APP"/releases/* 2>/dev/null | tail -n +6); do
  [[ "$keep" == *" $d "* ]] || { rm -rf "$d"; say "Removed old version $d."; }
done
say "Update finished."
