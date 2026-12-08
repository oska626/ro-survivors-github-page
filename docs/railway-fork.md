# This fork's Railway connection

The browser game is published at https://oska626.github.io/ro-survivors-github-page/.
The private-room service is hosted separately on Railway.

- Health check: https://ro-survivors-github-page-production.up.railway.app/town-rooms/healthz
- Room connection: `wss://ro-survivors-github-page-production.up.railway.app/town-rooms/v1`
- Town channel: `oska626-ro-survivors-south-gate-v1`

The endpoint and channel are configured in
`ro-survivors-frontend-2026-12-02/standalone-town-config.json`.
Town movement, general chat, and whispers still use the existing Supabase service.
The distinct channel separates this fork's plaza from other forks; it is not an
access-control mechanism. Use a password-protected room for private room chat.

## Publishing custom changes

The GitHub repository variable `RO_DEPLOY_BRANCH` is set to `main`.
Pushes to `main` run the existing deployment checks and publish changed game
content. Auto Sync skips its work while a custom publication branch is selected,
so upstream releases do not replace this fork's website.

After changing frontend files, run `python3 scripts/update-precache.py`, then
`python3 scripts/check-deployment.py`, and include the updated `sw.js` in the commit.

This service currently supports chat rooms. Shared co-op battles still need to
be implemented.
