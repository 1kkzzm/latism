# Running Latism on a VPS

The server runs Latism as a systemd service that listens on `127.0.0.1` only. Cloudflare Tunnel connects it
to the Internet (no open ports, no certificates to renew) and Cloudflare Access signs people in. Every compile
runs in the Docker sandbox. Tested on Ubuntu 24.04 (ARM and x86).

| What | Where |
|---|---|
| Code (one folder per release) | `/opt/latism/releases/<time>`, `/opt/latism/current` is the running one |
| Settings | `/etc/latism/latism.env` (see `.env.example`) |
| Projects | `/var/lib/latism/data` (owned by the `latism` user) |
| Logs | `journalctl -u latism -f`, `journalctl -u cloudflared -f` |

## First setup

1. Add the server to `~/.ssh/config` on your computer, so `ssh latism` works:
   ```
   Host latism
     HostName <server IP>
     User ubuntu
     IdentityFile ~/<your key>
   ```
2. Install everything (Docker, Node.js, cloudflared, fonts, omp, the TeX Live image):
   ```bash
   scp deploy/setup-vps.sh latism: && ssh latism sudo bash setup-vps.sh
   ```
3. Deploy the code: `bash deploy/deploy.sh` (from Git Bash on Windows).
4. Create the tunnel on the server (the login prints a link: open it and pick your domain):
   ```bash
   cloudflared tunnel login
   cloudflared tunnel create latism
   cloudflared tunnel route dns latism latism.example.com
   ```
   Then write `/etc/cloudflared/config.yml` and copy the credentials file next to it:
   ```yaml
   tunnel: <tunnel id>
   credentials-file: /etc/cloudflared/<tunnel id>.json
   ingress:
     - hostname: latism.example.com
       service: http://127.0.0.1:3001
     - service: http_status:404
   ```
5. In the Cloudflare Zero Trust dashboard, add a self-hosted Access application for the same hostname with the
   path `api` (the home page stays public) and an *Allow* policy: *Everyone* is fine, since Latism only lets
   admins and people a project is shared with start projects, or list emails to stop strangers earlier. For Google
   sign-in, add Google under *Integrations → Identity providers* (OAuth client redirect URI:
   `https://<team>.cloudflareaccess.com/cdn-cgi/access/callback`), pick it as the application's only login
   method and turn on *Instant Auth*. Put its **AUD tag** in `ACCESS_AUD`, your team domain
   (`<team>.cloudflareaccess.com`) in `ACCESS_TEAM_DOMAIN` and your email in `ADMIN_EMAILS`, in
   `/etc/latism/latism.env`, then `sudo systemctl restart latism`. The log must say `Sign-in: Cloudflare Access`.
6. Only then start the tunnel: `sudo cloudflared service install`. Before Access is set up, anyone reaching the
   app could open every project.

## Serving straight from the VPS (no Cloudflare proxy)

Through Cloudflare's free plan some networks are routed far away (Vietnamese ISPs often reach a US data
centre, then the tunnel to a VPS in Singapore), which makes every request and PDF slow. Caddy can serve Latism
directly instead, with its own Let's Encrypt certificate:

1. `sudo apt-get install -y caddy`, copy [`Caddyfile`](Caddyfile) to `/etc/caddy/Caddyfile` with your hostname,
   then `sudo systemctl reload caddy`.
2. Open TCP 80 and 443: in the server's firewall (`sudo iptables -I INPUT 5 -p tcp --dport 443 -j ACCEPT`, the
   same for 80, then `sudo netfilter-persistent save`) and in the cloud provider's (on Oracle Cloud, an ingress
   rule in the subnet's security list).
3. Point the hostname's DNS at the server: an `A` record to its IP, **DNS only** (grey cloud). Caddy gets the
   certificate within a minute. Google sign-in (`GOOGLE_CLIENT_ID`) keeps working; Cloudflare Access does not
   apply any more.

## Updating

`bash deploy/deploy.sh` uploads the working copy (uncommitted changes included), installs it as a new release
and restarts the service; it takes about ten seconds. Open editors reconnect by themselves. If the new release
does not start, the log is printed. To go back: `ln -sfn /opt/latism/releases/<older> /opt/latism/current`
and `sudo systemctl restart latism`.

## AI assistant

The **Assistant** button (or Ctrl+K) in the editor rewrites the selected lines, or the whole file, following an
instruction, and shows the changes for review before anything is written. The server runs
[omp](https://github.com/can1357/oh-my-pi) with every tool turned off, so the model only sees the text and can
only answer with text.

The model is set with `AI_MODEL` and signs in with a key in `/etc/latism/latism.env`, e.g. a free Gemini key
from <https://aistudio.google.com/apikey> in `GEMINI_API_KEY`. Free models are often busy ("high demand"), so
`AI_MODEL` can list several, comma separated: when one fails before it starts answering, the next is tried.
Other providers work too (see `omp --help`, e.g. `OPENROUTER_API_KEY` with a `:free` model), or sign omp in
once as the service user: `sudo -u latism -H omp login`. Restart Latism after changing the settings.

## Backups

Everything worth keeping is in `/var/lib/latism/data`. For a copy on your computer:

```bash
ssh latism 'sudo tar -czf - -C /var/lib/latism data' > latism-backup.tar.gz
```
