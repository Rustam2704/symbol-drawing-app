# Drawing App Project Memory

This file is the durable operational memory for the project. Update it whenever repository, hosting, domain, authentication, or deployment state changes.

## Production

- Public site: `https://signs.fanatic.space/`
- Hosting provider: Oracle VPS (`150.136.82.71`) behind the Cloudflare proxy
- Origin web server: nginx
- Server web root: `/var/www/signs`
- nginx site configuration: `/etc/nginx/sites-available/signs.fanatic.space`
- Source repository: `https://github.com/Rustam2704/symbol-drawing-app`
- Production branch: `main`
- Local repository: `D:\projects\Drawing-app`

## Credentials

- Local credential file: `.deploy/access.local.env`
- The credential file is excluded from Git through `.gitignore`.
- A valid GitHub PAT for account `Rustam2704` is stored there as `GITHUB_TOKEN`.
- SSH user: `ubuntu`
- SSH private key: `D:\Documents\oracle-rustdesk-keys\ssh-key-2026-07-11.key`
- The key path and server connection facts are also recorded in `.deploy/access.local.env`.
- Cloudflare changes currently use the authenticated Dashboard browser session; no Cloudflare API token is required for this deployment path.
- Do not describe the GitHub PAT as a Cloudflare token.

## Deployment Model

- `signs.fanatic.space` is not a Cloudflare Pages project. Cloudflare DNS has a proxied `A` record for `signs` pointing to `150.136.82.71`.
- Publish source changes to GitHub `main`, then deploy only the intended committed web files from that commit to `/var/www/signs` over SSH.
- Preserve the previous server files under `/var/backups/signs/<UTC timestamp>/` before replacement.
- Server files are owned by `www-data:www-data` with mode `0644`.
- nginx gives JS and other static files a seven-day cache lifetime. After replacing cached files, use Cloudflare Dashboard → `fanatic.space` → Caching → Configuration → Custom Purge and purge the exact public URLs.
- The local ignored helper `.deploy/install-web-files.sh` installs `app.js` and `modules/delete-effect-controller.js` from a Git archive and creates the server backup.

## Current Deployment State

- GitHub `main` is at commit `26bf1e9`; the animation change itself is commit `02c4b97` (`Always play delete particle animations`).
- On 2026-08-01, committed versions of `app.js` and `modules/delete-effect-controller.js` were deployed over SSH to `/var/www/signs`.
- Server backup: `/var/backups/signs/20260801T002904Z`.
- Cloudflare Custom Purge was successfully submitted for:
  - `https://signs.fanatic.space/app.js?v=layout-independent-undo`
  - `https://signs.fanatic.space/modules/delete-effect-controller.js`
- Public verification after the purge returned HTTP 200 for both normal URLs, with fresh Cloudflare cache ages of 10–11 seconds, and neither response contained `prefers-reduced-motion` or `reducedMotion`.

## Verification

- Fetch `app.js` and `modules/delete-effect-controller.js` from the public site with a unique cache-busting query parameter.
- Production is updated only when neither file contains `prefers-reduced-motion` or `reducedMotion`.
- Do not report deployment success based only on a successful GitHub push.

## Maintenance Rule

After every successful deployment or infrastructure change, record the exact mechanism, server, web root, branch/commit, server backup path, Cloudflare purge action, and public verification result here. Store credential values only in `.deploy/access.local.env`; store private-key paths here, not private-key contents.
