# Drawing App Project Memory

This file is the durable operational memory for the project. Update it whenever repository, hosting, domain, authentication, or deployment state changes.

## Production

- Public site: `https://signs.fanatic.space/` — the pad alone. Learn and Generate Symbols need the program's server and are not published.
- Hosting: Cloudflare Worker `signs` with static assets, attached by the zone route `signs.fanatic.space/*` (zone `fanatic.space`). Its files are `site/out`, written by `site/src/main.rs`; its settings are `site/wrangler.jsonc` and `site/worker.js`.
- Behind the Worker: the Oracle VPS (`150.136.82.71`, nginx, web root `/var/www/signs`, configuration `/etc/nginx/sites-available/signs.fanatic.space`). Cloudflare DNS has a proxied `A` record for `signs` that points to it. The Worker passes on every address that is none of its files, so the VPS still answers those (`/learn` and `/generate` there show the pad as it was in July 2026). `wrangler delete` in `site/` gives the whole name back to the VPS.
- The tablet app "Signs" (`space.fanatic.tab.signs`) is a WebView that opens the public site; it gets a release through the site.
- Source repository: `https://github.com/Rustam2704/symbol-drawing-app`, production branch `main`.
- Local repository: `/home/fanatic/ai/claude/symbols/app` (until September 2026: `D:\projects\Drawing-app` on the Windows laptop).

## Credentials

- Cloudflare: `wrangler` is logged in on the Linux PC through OAuth (`~/.config/.wrangler`). No Cloudflare token is kept in the project.
- GitHub: `gh` is logged in on the Linux PC as `Rustam2704`; `git push` uses it.
- `.deploy/access.local.env` (excluded from Git) existed only on the Windows laptop: a GitHub PAT and the SSH facts of the VPS (user `ubuntu`, key `D:\Documents\oracle-rustdesk-keys\ssh-key-2026-07-11.key`). Publishing no longer goes through the VPS, so nothing here needs them.
- Do not describe the GitHub PAT as a Cloudflare token.

## Deployment Model

1. Commit and push to GitHub `main`.
2. `cd site && cargo run --release` writes `site/out`: the pad's files under `r/<release>/`, the page, `sw.js`, the manifest and `_headers`. The release is named by the bytes of all of it; its name is printed.
3. `wrangler deploy -c wrangler.staging.jsonc` publishes the folder under the trial address of the Worker `signs-staging` (workers.dev). Look at it there first.
4. `wrangler deploy` publishes it on `signs.fanatic.space`.
5. Go back: `wrangler rollback` (the former version of the Worker), or check out the former commit and publish again.

- Every release has its own addresses, so nothing has to be purged from Cloudflare's or a browser's cache: `/`, `/sw.js` and `/manifest.webmanifest` are always asked for again (`_headers`), and everything below `/r/` never changes.
- A browser that has opened the site keeps a whole release for work without a network. A newer release is fetched next to it while the page is open and is shown when the page is opened the next time (on the tablet: open with a network, wait about half a minute, close the app, open it again).
- Until 14.10.2026 the site was the VPS alone, and files were copied to it over SSH (`.deploy/install-web-files.sh` on the Windows laptop, backups under `/var/backups/signs/<UTC timestamp>/`, the last one `20260801T002904Z`). From 14.10.2026 to 25.12.2026 the Worker served a separate copy of the pad with its own fixes (`lenovo-tab-ricing/apps/signs-web`); it is kept in `symbols/sources/live-line-2026-10-14/`.

## Verification

- `curl -s https://signs.fanatic.space/ | grep '<base'` names the release that `cargo run --release` printed; `curl -s https://signs.fanatic.space/sw.js | head -1` names the same one.
- `curl -sI https://signs.fanatic.space/r/<release>/app.js` answers 200 with `immutable`.
- Open the site: the list says "Choose a local folder…", there are no links to Learn and Generate, a stroke stays after a reload, and the pad opens again with the network switched off.
- Do not report a deployment as done after the GitHub push alone.

## Current Deployment State

(written after each deployment)

## Maintenance Rule

After every successful deployment or infrastructure change, record here the mechanism, the branch and commit, the release, the version of the Worker and the result of the verification. Keep credential values out of this file and out of Git.
