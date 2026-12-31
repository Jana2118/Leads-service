#!/usr/bin/env bash
# Daily backups for every company, with an encrypted copy elsewhere.
# A backup counts as good only when that copy worked.
# UNTESTED: written on Windows. Go through deploy/CHECKLIST.md first.
set -uo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/common.sh"
need_root
need_setup

exec 9>/run/ileads-update.lock
flock -w 1800 9 || die "BACKUP FAILED: an update kept running for 30 minutes."

failed=0
for c in $(companies); do
  if [ ! -f "$DATA/$c/ileads.db" ]; then
    say "$c has no database yet. Skipped."
    continue
  fi
  if ! f=$(backup_now "$c"); then
    echo "BACKUP FAILED for $c: the local copy could not be made." >&2
    failed=1
    continue
  fi
  say "$c: local backup $f"
  if [ ! -f "$OFFSITE/restic.env" ] || [ ! -s "$OFFSITE/restic.pass" ]; then
    echo "BACKUP FAILED for $c: online storage is not set up. Run: sudo bash $APP/bin/setup-offsite.sh" >&2
    failed=1
    continue
  fi
  if ! restic_for "$c" cat config >/dev/null 2>&1; then
    restic_for "$c" init || { echo "BACKUP FAILED for $c: cannot open the online storage." >&2; failed=1; continue; }
  fi
  if restic_for "$c" backup --host ileads --tag "$c" "$f" \
    && run_as "$c" src/backup.js --confirm; then
    say "$c: encrypted copy stored online."
    restic_for "$c" forget --host ileads --group-by host --keep-daily 30 --keep-monthly 6 --prune \
      || echo "Warning: old online copies of $c could not be cleared." >&2
  else
    echo "BACKUP FAILED for $c: the online copy did not work." >&2
    failed=1
  fi
done

[ "$failed" -eq 0 ] || die "At least one backup failed. After 48 hours /api/health reports it."
say "All backups finished."
