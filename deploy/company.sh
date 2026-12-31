#!/usr/bin/env bash
# company.sh <short-name> <command>   Everyday commands for one company.
# UNTESTED: written on Windows. Go through deploy/CHECKLIST.md first.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/common.sh"
need_root
need_setup
usage="Usage: sudo bash company.sh <short-name> status|logs|restart|setup-code|reset-link <email>|backups|online|fetch <snapshot|latest> <folder>|restore <file>"
[ $# -ge 2 ] || die "$usage"
name=$1; cmd=$2
check_name "$name"

case "$cmd" in
  fetch)
    # Works on a new server too, before the company exists again.
    [ $# -eq 4 ] || die "$usage"
    mkdir -p "$4"
    restic_for "$name" restore "$3" --target "$4"
    say "Fetched. The file is:"
    find "$4" -name '*.db'
    exit 0 ;;
  online)
    restic_for "$name" snapshots
    exit 0 ;;
esac

need_company "$name"
case "$cmd" in
  status)
    systemctl --no-pager status "ileads@$name" || true
    say "Health answer: $(health_code "$name") (200 is good)" ;;
  logs)
    journalctl -u "ileads@$name" -n 100 --no-pager ;;
  restart)
    systemctl restart "ileads@$name"
    if wait_healthy "$name"; then say "$name restarted and is healthy."
    else die "$name is not healthy. See: sudo journalctl -u ileads@$name -n 30"; fi ;;
  setup-code)
    journalctl -u "ileads@$name" --no-pager | grep "First setup code" | tail -n 1 || say "No setup code in the log." ;;
  reset-link)
    [ $# -eq 3 ] || die "$usage"
    run_as "$name" src/reset-link.js "$3" ;;
  backups)
    say "On this server:"
    ls -1t "$DATA/$name/backups/"*.db 2>/dev/null || say "  none"
    if [ -f "$OFFSITE/restic.env" ]; then say "Online:"; restic_for "$name" snapshots; fi ;;
  restore)
    [ $# -eq 3 ] && [ -f "$3" ] || die "$usage"
    read -r -p "Replace the data of $name with $3? Type yes: " ok
    [ "$ok" = yes ] || die "Nothing was changed."
    tmp=$DATA/$name/restore-input.db
    install -m 600 -o "$SVC_USER" -g "$SVC_USER" "$3" "$tmp"
    systemctl stop "ileads@$name"
    say "Stopped $name."
    result=0
    run_as "$name" src/restore.js "$tmp" || result=1
    rm -f "$tmp"
    systemctl start "ileads@$name"
    [ "$result" -eq 0 ] || die "Restore failed. $name was started again with its old data."
    if wait_healthy "$name"; then say "$name is running with the restored data."
    else die "$name is not healthy. See: sudo journalctl -u ileads@$name -n 30"; fi ;;
  *)
    die "$usage" ;;
esac
