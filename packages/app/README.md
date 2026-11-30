# @tesserajs/app

Tessera as a self-hosted dashboard app: sign-in, users and roles, dashboards with folders, stars and search, a drag-and-drop editor, and datasources (Postgres, MySQL, Redis, Prometheus). One Node process and one Postgres database.

Two ways to run it: [on a Linux server with npm and systemd](#install-on-a-server), or [with Docker](#docker).

## What you need

- Linux with systemd (other systems work too; the service file below is for systemd)
- Node.js 20 or later: `node --version`
- PostgreSQL 13 or later, for the app's own data
- A reverse proxy for HTTPS (nginx or Caddy) if people reach it over a network

## Install on a server

The commands below are for Debian or Ubuntu. Replace `dash.example.com` and the passwords.

**1. Install the app and make a user to run it**

```sh
sudo npm install -g @tesserajs/app
command -v tessera-app          # e.g. /usr/bin/tessera-app; the service file uses this path
sudo useradd --system --home /nonexistent --shell /usr/sbin/nologin tessera
```

**2. Create the database**

```sh
sudo -u postgres psql \
  -c "CREATE ROLE tessera_app LOGIN PASSWORD 'a-long-random-password'" \
  -c "CREATE DATABASE tessera_app OWNER tessera_app"
```

The app's tables go in schema `tessera`. Its role needs no other database.

**3. Write the settings file**

```sh
tessera-app gen-key             # prints a key for TESSERA_SECRET_KEYS
sudo mkdir -p /etc/tessera
sudo install -m 600 -o tessera -g tessera /dev/null /etc/tessera/app.env
sudoedit /etc/tessera/app.env
```

```sh
TESSERA_STORE_URL=postgres://tessera_app:a-long-random-password@127.0.0.1:5432/tessera_app
TESSERA_SECRET_KEYS=k1:<the key from gen-key>
TESSERA_PUBLIC_ORIGIN=https://dash.example.com
HOST=127.0.0.1
PORT=3101
```

All settings ([`deploy/app.env.example`](deploy/app.env.example) has them with comments):

| Setting | Meaning | Default |
| --- | --- | --- |
| `TESSERA_STORE_URL` | Postgres URL for the app's own data (required) | |
| `TESSERA_SECRET_KEYS` | Seals datasource passwords: `id:key`, newest first. Without it, datasources can't be added | |
| `TESSERA_PUBLIC_ORIGIN` | The URL people open. Needed behind a proxy; makes the session cookie `Secure` on https | `http://<host>` |
| `TESSERA_SETUP_CODE` | The first-run setup code | random, printed in the log |
| `TESSERA_SCHEMA` | Postgres schema | `tessera` |
| `TESSERA_SESSION_DAYS` | Days a session lasts without use | 14 |
| `HOST`, `PORT` | Where it listens | `127.0.0.1`, `3101` |

**4. Create the first admin**

Either from the terminal:

```sh
sudo -u tessera tessera-app user create --env-file /etc/tessera/app.env \
  --email you@example.com --name "Your Name" --role admin
```

It prints a random password once. Or skip this: on first start the log shows a setup code (`journalctl -u tessera-app`), and the setup page asks for it.

**5. Run it as a service**

```sh
curl -fsSLO https://raw.githubusercontent.com/amarrockz-code/tessera/main/packages/app/deploy/tessera-app.service
sudo cp tessera-app.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now tessera-app
systemctl status tessera-app
curl -s http://127.0.0.1:3101/api/health
```

The [service file](deploy/tessera-app.service) runs it as the `tessera` user with no access to the rest of the machine.

**6. Put HTTPS in front**

Caddy gets a certificate by itself. `/etc/caddy/Caddyfile`:

```
dash.example.com {
    reverse_proxy 127.0.0.1:3101
}
```

For nginx, see [`deploy/nginx.conf.example`](deploy/nginx.conf.example) (certificates from certbot).

## Docker

The image `ghcr.io/amarrockz-code/tessera-app` (linux/amd64 and linux/arm64) is the npm package on Node 22, running as a non-root user. Tags: the exact version (`0.1.1`), the minor line (`0.1`) and `latest`.

**With a Postgres you already have:**

```sh
docker run --rm ghcr.io/amarrockz-code/tessera-app:0.1 gen-key      # a key for TESSERA_SECRET_KEYS

docker run -d --name tessera --restart unless-stopped \
  -p 127.0.0.1:3101:3101 \
  -e TESSERA_STORE_URL='postgres://tessera_app:a-long-random-password@db.example.internal:5432/tessera_app' \
  -e TESSERA_SECRET_KEYS='k1:<the key>' \
  -e TESSERA_PUBLIC_ORIGIN='https://dash.example.com' \
  ghcr.io/amarrockz-code/tessera-app:0.1

docker logs tessera                                                    # shows the first-run setup code
```

`-p 127.0.0.1:3101:3101` keeps it reachable only from the machine, for a reverse proxy in front (step 6 above). Drop `127.0.0.1:` to expose it directly, e.g. on a private network. To use a settings file instead of `-e`, pass `--env-file app.env` (no quotes around values in that file).

**With Docker Compose, Postgres included** (`compose.yaml`):

```yaml
services:
  tessera:
    image: ghcr.io/amarrockz-code/tessera-app:0.1
    restart: unless-stopped
    ports:
      - "127.0.0.1:3101:3101"
    environment:
      TESSERA_STORE_URL: postgres://tessera_app:${DB_PASSWORD}@db:5432/tessera_app
      TESSERA_SECRET_KEYS: ${TESSERA_SECRET_KEYS}
      TESSERA_PUBLIC_ORIGIN: https://dash.example.com
    depends_on:
      db:
        condition: service_healthy
  db:
    image: postgres:17
    restart: unless-stopped
    environment:
      POSTGRES_USER: tessera_app
      POSTGRES_PASSWORD: ${DB_PASSWORD}
      POSTGRES_DB: tessera_app
    volumes:
      - tessera-db:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U tessera_app -d tessera_app"]
      interval: 5s
      retries: 10
volumes:
  tessera-db:
```

Put `DB_PASSWORD` and `TESSERA_SECRET_KEYS` in a `.env` file beside it, then `docker compose up -d`.

**Terminal commands** run inside the container:

```sh
docker exec -it tessera tessera-app user create --email you@example.com --name "Your Name" --role admin
docker exec -it tessera tessera-app user reset-password --email you@example.com
```

(With Compose: `docker compose exec tessera tessera-app ...`.) **Upgrade** by pulling the new tag and starting a new container; migrations run on start. **Back up** the database as in [Day to day](#day-to-day) (with Compose: `docker compose exec db pg_dump ...`), and keep the secret key safe separately.

## Day to day

```sh
journalctl -u tessera-app -f                                   # logs
sudo systemctl restart tessera-app                             # restart

# Users, when nobody can sign in as an admin (add --env-file /etc/tessera/app.env to each):
sudo -u tessera tessera-app user list
sudo -u tessera tessera-app user reset-password --email you@example.com
sudo -u tessera tessera-app user set-role --email you@example.com --role admin
```

Passwords are never taken as command arguments, because they would stay in the shell history. Without `--password-stdin` a random one is printed once; with it, the password is read from standard input (`printf '%s' "$PW" | tessera-app user create ... --password-stdin`). `reset-password` and `set-role` also re-enable a disabled account, and `reset-password` signs the user out everywhere.

**Back up** the schema and, separately, the secret key:

```sh
pg_dump --format=custom --schema=tessera --file=tessera-$(date +%F).dump \
  "postgres://tessera_app:...@127.0.0.1:5432/tessera_app"
# restore into an empty database:
pg_restore --dbname="postgres://tessera_app:...@127.0.0.1:5432/tessera_app" tessera-2026-12-01.dump
```

Without the key from `TESSERA_SECRET_KEYS`, saved datasource passwords can't be read after a restore; everything else can.

**Upgrade:**

```sh
sudo npm install -g @tesserajs/app@latest
sudo systemctl restart tessera-app      # migrations run on start
```

**Rotate the secret key:** put a new key first (`TESSERA_SECRET_KEYS=k2:<new>,k1:<old>`), restart, run `sudo -u tessera tessera-app rotate-keys --env-file /etc/tessera/app.env`, then remove `k1` and restart.

## Import and templates

**Import** on the Dashboards page (editors and admins) takes a dashboard from three places:

- **Templates** that come with the app: PostgreSQL database health, MySQL tables and storage, Prometheus targets and scrapes, Linux host (node_exporter), Redis server info.
- **A file** exported from Tessera or from Grafana.
- **grafana.com**: a dashboard id such as `1860`, or its address. The server downloads it from grafana.com, the only host it contacts for this, so the server needs outgoing HTTPS.

Then you pick which of your datasources each of its datasources should use (the app pre-picks one when it is the only one of that type), a title and a folder. Grafana dashboards are converted. Anything that can't be carried over, such as text panels, transformations or plugin panels, is listed before you create it. Imported dashboards are ordinary dashboards: edit them like any other.

## Roles

| Role | Can |
| --- | --- |
| viewer | View the dashboards shared with them (the viewer role or their name on the dashboard's access list) |
| editor | Also see and edit every dashboard, run unsaved queries in the editor, and manage folders |
| admin | Also manage users and datasources |

An admin can't demote or disable themselves, so one admin always remains. The terminal commands above are the way back in if that admin is lost.

## Security

- Passwords: scrypt. Sessions: an `HttpOnly`, `SameSite=Lax` cookie; only its SHA-256 is stored.
- 10 failed sign-ins for one email lock it for 15 minutes.
- Requests that change something must come from the app's own origin. Pages carry a strict Content-Security-Policy.
- Viewers never send queries: they send a dashboard and panel id, and the server runs the saved query. Datasources run read-only (read-only transactions for SQL, a read-command allowlist for Redis); give each one a read-only database role.

## Develop

From the repository root: `pnpm app` builds everything and serves on http://127.0.0.1:3101 with the settings in `.env.app`. Tests: `pnpm test` (live tests need `TESSERA_TEST_PG_URL`).
