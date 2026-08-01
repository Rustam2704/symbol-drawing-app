# Drawing App Project Memory

This file is the durable operational memory for the project. Update it whenever repository, hosting, domain, authentication, or deployment state changes.

## Production

- Public site: `https://signs.fanatic.space/`
- Hosting provider: Cloudflare Pages
- Source repository: `https://github.com/Rustam2704/symbol-drawing-app`
- Production branch: `main`
- Local repository: `D:\projects\Drawing-app`

## Credentials

- Local credential file: `.deploy/access.local.env`
- The credential file is excluded from Git through `.gitignore`.
- A valid GitHub PAT for account `Rustam2704` is stored there as `GITHUB_TOKEN`.
- No Cloudflare API token has been recovered or recorded as of 2026-08-01.
- Do not describe the GitHub PAT as a Cloudflare token.

## Deployment Model

- Previous successful Cloudflare Pages deployments used a GitHub-connected Pages workflow: push the production branch, then Cloudflare deploys the connected repository.
- This is the same workflow documented in `D:\projects\pizdec\CLOUDFLARE_PAGES.md` for the related `fanatic.space` infrastructure.
- Routine source publication command: push `main` to `origin`.
- Cloudflare Dashboard authorization is separate from the GitHub PAT and may be held through a browser/OAuth session.

## Current Deployment State

- GitHub commit `02c4b97` (`Always play delete particle animations`) was pushed to `origin/main` on 2026-08-01.
- That commit removes `prefers-reduced-motion` handling from the delete and reverse-delete particle flows.
- After the push, `https://signs.fanatic.space/` continued serving the older code containing `prefers-reduced-motion`.
- Therefore the GitHub push succeeded, but the Cloudflare Pages production deployment did not update.
- The next infrastructure action is to inspect or restore the Cloudflare Pages GitHub connection for `Rustam2704/symbol-drawing-app`, production branch `main`, then redeploy commit `02c4b97`.

## Verification

- Fetch `app.js` and `modules/delete-effect-controller.js` from the public site with a unique cache-busting query parameter.
- Production is updated only when neither file contains `prefers-reduced-motion` or `reducedMotion`.
- Do not report deployment success based only on a successful GitHub push.

## Maintenance Rule

After every successful deployment or infrastructure change, record the exact mechanism, project identifier, branch, command or dashboard action, resulting deployment identifier, and verification result here. Store any new credential value only in `.deploy/access.local.env`.
