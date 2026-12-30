# Drawing App Project Memory

This file is the durable operational memory for the project. Update it whenever repository, hosting, domain, authentication, or deployment state changes.

## Production

- Public site: `https://signs.fanatic.space/` — the pad alone. Learn and Generate Symbols need the program's server and are not published.
- Hosting: Cloudflare Worker `signs` with static assets, attached by the zone route `signs.fanatic.space/*` (zone `fanatic.space`). Its files are `site/out`, written by `site/src/main.rs`; its settings are `site/wrangler.jsonc` and `site/worker.js`.
- Behind the Worker: the Oracle VPS (`150.136.82.71`, nginx, web root `/var/www/signs`, configuration `/etc/nginx/sites-available/signs.fanatic.space`). Cloudflare DNS has a proxied `A` record for `signs` that points to it. The Worker passes on every address outside `/r/` that is none of its files, so the VPS still answers those (`/learn` and `/generate` there show the pad as it was in July 2026). The release `a95792b6eba5ceb1` was published with an earlier `site/worker.js` and passes on a missing address under `/r/` as well; a release published with `site/worker.js` as it is now answers everything under `/r/` itself, a missing address with a 404 that is not kept. `wrangler delete` in `site/` gives the name back to the VPS only for browsers that have never opened the site. A browser that has opened it goes on showing the pad from its service worker and the stored release until that worker is replaced or removed; for that, a release whose `sw.js` unregisters itself and empties the stores has to be published before the deletion, and it reaches only the browsers that open the site while it is published.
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

- 25.12.2026, 00:13 UTC: release `a95792b6eba5ceb1` of commit `d05ae14` (GitHub `main`) was published with `wrangler deploy` from `site/`. Version of the Worker `signs`: `f368768e-3329-4eb7-93dc-d45e0f808221`. The version before it, the separate copy of 14.10.2026: `9cf389e5-7b17-4997-8685-e58b36858be8` (`wrangler rollback 9cf389e5-7b17-4997-8685-e58b36858be8 --name signs` brings it back).
- The same folder is on the trial address of `signs-staging` (version `11c9525b-a08a-4ee1-b612-e362fabf7146`).
- Verified on the public address after publishing: `/` and `/sw.js` name the release; `/r/a95792b6eba5ceb1/app.js` answers 200 with `immutable`; in headless Firefox and Chromium a new visitor draws, opens a PDF, deletes, and does all of it again without a network; a browser that still had the worker of the former site showed the former page once more, got the release in the background (17 s in Chromium), and showed it at the next opening, with nothing of the former site left in its storage.
- Not verified: the tablet app itself (no device was connected).

## Maintenance Rule

After every successful deployment or infrastructure change, record here the mechanism, the branch and commit, the release, the version of the Worker and the result of the verification. Keep credential values out of this file and out of Git.
