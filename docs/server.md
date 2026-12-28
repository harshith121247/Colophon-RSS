# Running Colophon on a server

For the owner. Type passwords and keys only on the server itself, never in a chat.

## 1. What you need first

| What                   | Why                                | Where                                                  |
| ---------------------- | ---------------------------------- | ------------------------------------------------------ |
| A server               | runs Colophon                      | Oracle Cloud, Always Free                              |
| A web address          | https needs one                    | any domain you own                                     |
| A new Gmail account    | sends sign-up emails, 500 a day    | turn on 2-Step Verification, then make an app password |
| A storage bucket       | holds backups away from the server | Backblaze B2, 10 GB free; bucket private               |
| A place for one secret | opens your backups                 | your password manager, or paper                        |

**The server:** Ubuntu 24.04 (not "Minimal"), shape `VM.Standard.A1.Flex` with 2 OCPUs and 12 GB,
boot volume 100 GB, and "Always Free-eligible" shown next to it. Save the SSH key it offers. "Out
of capacity" means trying again later or in another availability domain.

**Open the doors:** in the server's network, _Security List → Add Ingress Rules_, source
`0.0.0.0/0`, TCP, destination ports `80` and `443`. Nothing else; `22` is there already.

**The address:** at your domain's provider, add an `A` record pointing to the server's public IP.

**The bucket:** create a private bucket, Object Lock off. In its _Lifecycle Settings_ choose "Keep
only the last version of the file": otherwise deleted backups are only hidden and still fill the 10
GB. Then make an application key limited to this bucket that can read and write. Note the endpoint (`https://s3.….backblazeb2.com`), key ID and key.

## 2. Setting it up

```sh
ssh -i <your key file> ubuntu@<server ip>
git clone https://github.com/harshith121247/colophon-reader.git colophon && cd colophon
sudo infra/server/setup.sh          # asks a few questions, shows your backup key once
sudo infra/server/colophon start    # the first time takes 10 to 20 minutes
```

Then open your address, sign up, confirm the email, and make yourself an admin:

```sh
sudo infra/server/colophon admin you@example.com
```

Settings now has a link to the admin page.

**One more thing, outside the server:** a free uptime watcher (UptimeRobot, for example) that opens
`https://<your address>/api/status` every 5 minutes. The server can email you when a part of it is
in trouble, but not when all of it is off.

**"Continue with Google" (optional):** without it, readers use the link sent by email.

1. At console.cloud.google.com open _Google Auth Platform_ and press _Get started_: app name
   Colophon, your support email, audience **External**.
2. _Branding_: home page `https://<your address>`, privacy policy `/privacy`, terms `/terms`.
3. _Clients → Create client_: type **Web application**, and as authorised redirect address
   `https://<your address>/api/auth/google/callback`.
4. _Audience → Publish app_. Until then only test users you list can sign in.
5. On the server: `sudo infra/server/colophon google`, and paste the client ID and secret there.

## 3. Looking after it

`sudo infra/server/colophon` alone lists every command.

| When               | Do                                                                |
| ------------------ | ----------------------------------------------------------------- |
| New version        | `colophon update` (backs up first)                                |
| An alert email     | open `/admin`; then `colophon status` and `colophon logs worker`  |
| Once a month       | `colophon check-backup`, with your key: proves key and backup fit |
| Someone misbehaves | `/admin` → find the email → Change → Block                        |
| Changing a setting | edit `infra/server/.env` (`sudo nano`), then `colophon start`     |

**What alerts mean**

| Alert                  | Usually                                                                    |
| ---------------------- | -------------------------------------------------------------------------- |
| Fetching feeds on time | the worker or scheduler is stuck: `colophon logs worker`, `colophon start` |
| Websites answering     | the server's own connection; wait an hour first                            |
| Preparing new articles | catching up after an update; goes away by itself                           |
| Background work        | something fails again and again: `colophon logs worker`                    |
| Pages without errors   | `colophon logs api`                                                        |
| Room on the disk       | lower `ARTICLE_RETENTION_DAYS` in `.env`                                   |
| Nightly backup         | `colophon backup` shows why; often the storage key or a full bucket        |

## 4. When the server is lost

1. Make a new server and do part 2 again. Setup makes a new backup key; keep the old one too.
2. `sudo infra/server/colophon backups` lists what is stored.
3. `sudo infra/server/colophon restore colophon-<date>.dump.age` and enter the **old** key.
4. Point the address at the new server.

Accounts, feeds, starred and saved articles come back as of that night. Pictures in older articles
need `IMAGE_PROXY_KEYS` from the old `.env`; without it they return after
`colophon reprocess`, a few hours of work in the background.

## 5. How many people fit

`pnpm perf:load` measured 300 people reading at the same moment comfortably on this size, so
sign-ups stop at 300 accounts (`MAX_ACCOUNTS`). Usually a tenth are there at once. When the admin
page stays fast and calm, raise it.
