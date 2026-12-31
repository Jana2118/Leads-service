# Checklist for a new, empty server

**These scripts are untested.** They were written on a Windows computer and have never run on Linux. Go through this list on an empty test server before any real data is on it. Use a test domain and a test storage bucket.

Run commands with `sudo bash /opt/ileads/bin/<script>`.

## Before you start
- [ ] The provider's web console opens, so you can get in even if SSH breaks.
- [ ] `for f in deploy/*.sh; do bash -n "$f" || echo "Syntax error in $f"; done` prints nothing.

## setup-server.sh
- [ ] Signed in with a password (if the server allows it), the script leaves SSH unchanged.
- [ ] Signed in with your SSH key, the script finishes and turns off password sign-in.
- [ ] Keep that window open. A second window signs in with the key. `ssh -o PubkeyAuthentication=no user@server` is refused.
- [ ] Running it a second time finishes without errors.
- [ ] `node -v` shows v26. `id ileads` shows no admin groups.
- [ ] `sudo ufw status` shows only 22, 80 and 443.
- [ ] `systemctl list-timers ileads-backup.timer` shows the next run at 01:00 India time.
- [ ] `sudo unattended-upgrade --dry-run` runs.

## First install and companies
- [ ] `update.sh <zip>` installs the version.
- [ ] `new-company.sh one one.example.com` and `new-company.sh two two.example.com` give different ports.
- [ ] Running `new-company.sh` again keeps the same settings.
- [ ] `sudo ls -l /etc/ileads` shows `-rw-r-----` with `root ileads`.
- [ ] After filling in the email lines and restarting, `company.sh one setup-code` shows a code.
- [ ] Both addresses open with https, and http redirects to https.
- [ ] `sudo kill -9 $(systemctl show -p MainPID --value ileads@one)`: the portal is back within seconds.
- [ ] After `sudo reboot` both portals come back by themselves.

## Backups
- [ ] Before `setup-offsite.sh`, `backup-all.sh` reports a failure.
- [ ] `setup-offsite.sh` works, and `backup-all.sh` then finishes.
- [ ] `company.sh one backups` lists a local and an online copy.
- [ ] `company.sh one fetch latest /root/test` fetches a file.
- [ ] `company.sh one restore <file>` works, and a `before-restore-` file appears.
- [ ] With a wrong storage key, `backup-all.sh` fails. Fix it with `setup-offsite.sh`.
- [ ] `company.sh one reset-link <email>` prints a working link.

## Updates
- [ ] A second zip updates both companies, one at a time.
- [ ] Running the same zip again changes nothing.
- [ ] A deliberately broken zip (for example with `throw new Error('test')` at the top of `src/index.js`) goes back to the old version and stops at the first company.
- [ ] A broken zip that also adds a migration puts the old database back.

## Removal
- [ ] `remove-company.sh two` with the wrong name typed removes nothing.
- [ ] With the right name, `two` is gone, `one` still works, and a last backup is in `/var/backups/ileads`.
- [ ] Running it again says there is nothing to remove.

## Logs
- [ ] `sudo journalctl -u ileads@one` and `/var/lib/ileads/one/logs/server.log` hold no phone numbers, emails, passwords or message texts. The one-time setup code is expected there before setup.
