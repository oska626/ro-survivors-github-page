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

## Two-player co-op prototype

Click **Co-op** in character selection or the fountain plaza. Create a party
with a password, share the eight-character invitation code or link, and have
one friend join with the same password. The host can start once both characters
are in the party. Both maps must finish loading before the countdown starts.
Characters with a saved solo run must finish or discard it before joining co-op.
Closing the party dialog leaves the party.

The prototype supports Prontera at normal speed. Each player uses their own
local character. The native co-op controller shares enemies, damage, kills,
experience and zeny, and offers individual skill choices and shared loot rolls.
Stand near a downed teammate to revive them. The battle pauses while players
choose skills or loot.

The host's browser runs the shared battle. Keep that tab open and visible.
A disconnect ends the run; co-op checkpoints and mid-run reconnection are not
supported. Rewards and character progress use the existing local save system.

The same Railway service exposes `wss://ro-survivors-github-page-production.up.railway.app/coop/v1`.
Its capability check is `/coop/healthz`. The gateway enforces password admission,
two-player capacity, party isolation and host-only world updates. It relays the
native battle protocol rather than calculating combat on the server.

For development, run `npm ci`, then `npm run test:coop`. Browser tests require
Chrome or `npx playwright install --with-deps chromium`. Custom fork deployments
run unit tests and the two-browser co-op smoke test before publishing Pages.
