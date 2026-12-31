# Putting I Leads online

This guide takes you from an empty rented server to a working portal. You type commands in a terminal window. Copy each grey line, replace the example words, and press Enter.

In the examples, `acme` is the short name you choose for the company, `portal.example.com` is its address and `203.0.113.10` is the server's IP address.

> **The server scripts have not been tested on a real Linux server yet.** They were written on Windows. Before you put real customer data in, go through `deploy/CHECKLIST.md` on an empty test server.

## 1. What to buy or sign up for

| What | Why | Suggestion |
| --- | --- | --- |
| A rented Linux server | Runs the portal | Ubuntu 24.04 LTS or newer, 1–2 CPUs, 2 GB memory, 25 GB disk, in India if you can |
| A domain name | The address people type | You can use a part of a domain you already own, such as `portal.example.com` |
| A Resend account (resend.com) | Sends sign-in codes and password links | The free plan is enough to start |
| S3-compatible storage | Keeps encrypted backups somewhere else | Choose a different company from the server, for example Backblaze B2 or Cloudflare R2 |
| A free uptime monitor | Emails you when the portal is down | For example UptimeRobot or Better Stack |
| A password manager | Keeps keys and the backup password | For example Bitwarden |
| For WhatsApp, later | Sends alerts | A Meta business account, a payment method there, and a phone number that is not used in the normal WhatsApp app |

## 2. Point the domain to the server

1. Create the server and note its public IPv4 address.
2. Open the DNS settings where you manage the domain.
3. Add a record: type **A**, name `portal`, value `203.0.113.10`.
4. If the server also has IPv6, you may add an **AAAA** record with that address. Remove any old AAAA record for the same name.
5. If you use Cloudflare, set the record to "DNS only" (grey cloud).
6. Wait a few minutes. On your computer, `ping portal.example.com` should show the server's address.

If your provider has its own firewall in its website, open ports 22, 80 and 443 there too.

## 3. Email records at the domain

1. In Resend, open **Domains** and add your domain, for example `example.com`.
2. Resend shows a few DNS records (usually TXT and MX records for DKIM and SPF). Copy each one exactly into your DNS settings.
3. Wait until Resend marks the domain **Verified**.
4. In Resend, open **API Keys** and create a key with sending access only. Keep it in your password manager.

## 4. Prepare the server

### Make an SSH key (once)
On your Windows computer, open PowerShell:

```
ssh-keygen -t ed25519
Get-Content $HOME\.ssh\id_ed25519.pub
```

Give the text it prints to your provider when you create the server. Never share the file without `.pub`.

### Pack and copy the portal
In the `Backend` folder on your computer:

```
npm install
npm run package
scp .\release\ileads-*.zip root@203.0.113.10:~
ssh root@203.0.113.10
```

If your provider gave you a user such as `ubuntu`, use that instead of `root`.

### Run the setup
On the server:

```
sudo apt-get update && sudo apt-get install -y unzip
unzip -o ~/ileads-*.zip 'deploy/*' -d ~/first
sudo bash ~/first/deploy/setup-server.sh
sudo bash /opt/ileads/bin/update.sh ~/ileads-*.zip
```

This creates a separate user for the portal, installs Node.js and Caddy, turns on the firewall and security updates, and switches off password sign-in for the server. Keep the window open and check that a second window can still sign in.

## 5. Connect the backup storage

Create a private bucket and an access key at your storage provider. Then:

```
sudo bash /opt/ileads/bin/setup-offsite.sh
```

It asks for the storage address, bucket, keys and a **restic password** that locks the backups.

> **Save the restic password in a second safe place, such as your password manager.** If the server is lost and the only copy of that password was on it, nobody can ever open the backups.

## 6. Create the company and the first Admin

```
sudo bash /opt/ileads/bin/new-company.sh acme portal.example.com
sudo nano /etc/ileads/acme.env
```

Fill in:

```
EMAIL_API_KEY=your-resend-key
EMAIL_FROM="I Leads <no-reply@example.com>"
PRIVACY_URL=https://example.com/privacy
```

The part after `@` must be the domain verified at Resend. `PRIVACY_URL` may stay empty. Leave `BACKUP_DIR` empty. Save with Ctrl+O and Enter, and leave with Ctrl+X.

```
sudo bash /opt/ileads/bin/company.sh acme restart
sudo bash /opt/ileads/bin/company.sh acme setup-code
```

Open `https://portal.example.com`, enter the setup code and create the Admin. The code changes every time the portal restarts, so use the newest one.

Then make a first backup and check that it works:

```
sudo bash /opt/ileads/bin/backup-all.sh
```

## 7. Add users

1. Open **Settings**, then **Company**, and fill in the company details. The company phone number appears in customer reminders.
2. Check **Services & prices**.
3. In **Users & roles**, click **Add user**. Enter name, email, mobile, role and a first password of at least 10 characters.
4. Give the person that password privately. They can change it from the menu under their name with **Change my password**.

Roles: **Admin** can do everything. **Team Lead** sees all leads but not settings. **Employee** works on their own leads. **Sales** handles visits and deals. Admins and Team Leads also get a code by email on a new browser.

When someone leaves, switch off **Active**. Their history stays.

## 8. WhatsApp

Meta renames its menus from time to time. Look for the closest match.

1. At developers.facebook.com, create a business app and add WhatsApp.
2. Add and verify the business phone number. Copy its **Phone number ID**. This is a long number, different from the phone number itself.
3. Add a payment method in WhatsApp Manager.
4. In Meta Business Settings, create a **System user**, give it access to the app and the WhatsApp account, and generate a token that does not expire, with the permissions `whatsapp_business_messaging` and `whatsapp_business_management`.
5. Copy the **App secret** from the app's basic settings.
6. In WhatsApp Manager, create every template listed at the end of this guide and wait for approval.
7. Put the values in the settings file:

```
sudo nano /etc/ileads/acme.env
```

```
WA_TOKEN=the-system-user-token
WA_PHONE_NUMBER_ID=the-phone-number-id
WA_APP_SECRET=the-app-secret
```

Leave `WA_VERIFY_TOKEN` as it is, but copy its value. Restart with `sudo bash /opt/ileads/bin/company.sh acme restart`.

8. In the Meta app, open the WhatsApp **Configuration** (webhooks) page:
   - Callback URL: `https://portal.example.com/api/whatsapp/webhook`
   - Verify token: the value of `WA_VERIFY_TOKEN`
   - Save, then subscribe to the **messages** field.
9. Publish the app (live mode). Meta may not send reports for an unpublished app. If reports still do not arrive, check that the app is subscribed to your WhatsApp Business Account.
10. In the portal, open **WhatsApp Updates** and click **Send test message**. In **Message log** it should move from Sent to Delivered.
11. Choose working hours, schedules and reminders on the same page.

Messages created before WhatsApp was set up are never sent later. Replies from people are not shown in the portal.

## 9. Backups and restoring

Every night at 01:00 India time the server backs up each company, keeps the last 30 copies, and sends an encrypted copy to your storage. Online, 30 daily and 6 monthly copies are kept. If no complete backup has worked for 48 hours, the uptime monitor alerts you.

| To | Command |
| --- | --- |
| Back up now | `sudo bash /opt/ileads/bin/backup-all.sh` |
| See backups | `sudo bash /opt/ileads/bin/company.sh acme backups` |
| Fetch an online copy | `sudo bash /opt/ileads/bin/company.sh acme fetch latest /root/fetched` |
| Restore | `sudo bash /opt/ileads/bin/company.sh acme restore /path/to/file.db` |
| See why a backup failed | `sudo journalctl -u ileads-backup -n 50` |

A restore first saves the current data. Everyone has to sign in again afterwards.

### Practice restore every 3 months
Do this on another computer so the real portal is not touched.

1. Fetch the latest online copy on the server, or use restic directly on the other computer with the saved password. Using restic there also proves you can recover if the server is gone.
2. Copy the `.db` file and the latest `ileads-*.zip` to that computer. The file holds customer data, so use a trusted computer.
3. Install Node.js 26, unpack the zip and open a terminal in that folder. On Windows:

```
npm ci --omit=dev
$env:DATA_DIR="$HOME\ileads-practice"
npm run restore -- C:\path\to\file.db
npm start
```

4. Open http://localhost:8080 and sign in. Check that recent leads are there. Email and WhatsApp stay off as long as you set no keys.
5. Stop it with Ctrl+C and delete the practice folder and the `.db` file.

## 10. Uptime alert

In your uptime monitor, add an HTTP check for `https://portal.example.com/api/health` every 5 minutes and send alerts to your email or phone.

## 11. Updating

On your computer, in `Backend`:

```
npm test
npm run package
scp .\release\ileads-NEW.zip root@203.0.113.10:~
```

On the server:

```
sudo bash /opt/ileads/bin/update.sh ~/ileads-NEW.zip
```

It backs up every company and updates them one by one. If one fails, it goes back to the old version and stops. Update at a quiet time.

## 12. Adding a second company

Each company gets its own address, settings, data and WhatsApp number on the same server.

1. Add an A record for the new address, pointing to the same server.
2. Verify its email domain at Resend, or send from your own verified domain.
3. Run `sudo bash /opt/ileads/bin/new-company.sh second portal.second.com` and repeat steps 6 to 10.

To remove a company: `sudo bash /opt/ileads/bin/remove-company.sh second`. Give the company the last backup it saves, then delete that file and the company's folder in your online storage.

## 13. When something goes wrong

| Problem | What to do |
| --- | --- |
| The site does not open | Run `sudo bash /opt/ileads/bin/company.sh acme status`. If it is not running, read the last lines. They often name a missing setting. Fix it in `/etc/ileads/acme.env` and restart. |
| Error 502 | The portal is stopped. Same as above. |
| Certificate or "not secure" error | Check that the A record points to the server and ports 80 and 443 are open. Look at `sudo journalctl -u caddy -n 50`. |
| Nothing on the server answers | Check the provider's website and restart the server there. |
| "This address is not allowed" | `ALLOWED_IPS` in the settings file limits access. Use `any` for everyone. |
| No sign-in code or reset email | Check spam and the Resend dashboard. `company.sh acme logs` shows email errors. Meanwhile: `sudo bash /opt/ileads/bin/company.sh acme reset-link name@example.com` |
| "Too many tries" | Wait 15 minutes. |
| WhatsApp says not connected | Read the error on the WhatsApp page. Usually the token expired or lacks permission. |
| Messages stay on Sent | Delivery reports are not arriving. Check points 8 and 9 in section 8. |
| A message failed | Open it in the Message log. It says why, for example a template that is not approved. |
| Uptime alert but the site works | A backup is failing. Run `sudo journalctl -u ileads-backup -n 50`. |
| Disk full | Check with `df -h`. |

After any change to a settings file, run `sudo bash /opt/ileads/bin/company.sh acme restart`.

## 14. Before the team starts

- [ ] `https://` opens with a valid padlock, and `http://` redirects to it.
- [ ] `curl -I https://portal.example.com` shows `strict-transport-security`, `content-security-policy`, `x-content-type-options`, `referrer-policy` and `x-robots-tag`.
- [ ] Six wrong passwords on office Wi-Fi are blocked, while the same person can still sign in on mobile data.
- [ ] An Admin gets the email code in a private window.
- [ ] "Forgot password?" sends a working link.
- [ ] One real WhatsApp message reaches **Delivered**.
- [ ] A backup was restored on another computer.
- [ ] Stopping the portal for a few minutes (`sudo systemctl stop ileads@acme`) triggers the uptime alert. Start it again afterwards.

## 15. WhatsApp templates

Create each one with category **Utility** and language **English**. Copy names and text exactly, and give Meta a sample for each `{{n}}`. Meta may move a template to Marketing, which costs more.

**`ileads_test`**: 1 person who sent it, 2 time

```text
This is a test message from I Leads, sent by {{1}} on {{2}}. WhatsApp alerts are working, and you will get lead updates and reminders on this number.
```

**`ileads_new_lead`**: 1 name, 2 phone, 3 service and size, 4 city, 5 source, 6 call by

```text
A new lead has been assigned to you in I Leads.
Customer: {{1}}
Phone: {{2}}
Needs: {{3}}
City: {{4}}
Source: {{5}}
Please call by {{6}} and then update the status in the portal.
```

**`ileads_new_leads`**: 1 count, 2 file name, 3 first five leads

```text
New leads have been assigned to you in I Leads.
Number of new leads: {{1}}
They came from: {{2}}
The first ones are: {{3}}
Please make the first call within 30 minutes and update each lead in the portal.
```

**`ileads_lead_update`**: 1 lead, service and city, 2 old status, 3 current status, 4 what happened, 5 next action, 6 owner, 7 updated by and time

```text
The status of a lead has changed in I Leads.
Lead: {{1}}
Old status: {{2}}
Current status: {{3}}
What happened: {{4}}
Next action: {{5}}
Owner: {{6}}
Updated by: {{7}}
Open the portal to see the full history.
```

**`ileads_rollup`**: 1 stage, 2 period, 3 count, 4 changes

```text
Here is your lead update from I Leads.
Stage: {{1}}
Period: {{2}}
Number of changes: {{3}}
Changes: {{4}}
Open the portal to see every lead in detail.
```

**`ileads_summary`**: 1 dates, 2 new, 3 unqualified, 4 prospects, 5 opportunities, 6 pipeline, 7 won

```text
Here is the lead summary from I Leads for {{1}}.
New leads: {{2}}
Unqualified: {{3}}
Prospects: {{4}}
Opportunities: {{5}}
Pipeline: {{6}}
Won in this period: {{7}}
Open the portal to see the details.
```

**`ileads_reminder`**: 1 reminder name, 2 lead, 3 phone, 4 when, 5 status, 6 last update

```text
This is a reminder from I Leads.
Reminder: {{1}}
Lead: {{2}}
Phone: {{3}}
When: {{4}}
Current status: {{5}}
Last update: {{6}}
Please update the lead in the portal after you act on it.
```

**`ileads_visit_staff`**: 1 type, 2 customer, 3 phone, 4 when, 5 place, 6 things to carry

```text
This is an appointment reminder from I Leads.
Appointment: {{1}}
Customer: {{2}}
Phone: {{3}}
When: {{4}}
Place: {{5}}
Things to carry: {{6}}
Please mark the appointment as completed in the portal afterwards.
```

**`ileads_visit_customer`**: 1 customer, 2 company, 3 type, 4 when, 5 place, 6 staff name, 7 company phone

```text
Hello {{1}}, this is a reminder from {{2}} about your appointment.
Appointment: {{3}}
When: {{4}}
Place: {{5}}
Our team member: {{6}}
To change the time, please call us on {{7}}. Thank you.
```

**`ileads_overdue_tasks`**: 1 date, 2 count, 3 tasks

```text
Here are the overdue tasks in I Leads for {{1}}.
Number of overdue tasks: {{2}}
Tasks: {{3}}
Please open the portal to finish them or pass them on.
```
