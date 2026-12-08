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

## Private co-op

Click **Co-op** in character selection, the plaza, or the persistent party button.
Create a password party and share its eight-character invitation code. Two to
four players can start. The host selects the map; each character must satisfy
the original gearscore, previous-MVP, story and Job Level requirements. Finish
or discard a saved solo run, including a suspended solo tower run, first.

The party can gather in Prontera town or the South Gate. Prontera party movement
and chat use the private Railway connection. South Gate retains its existing
fork-scoped social transport. Returning after battle keeps the password party
until the host leaves. Once everyone returns, the host can select the next map.

All 15 native battle entry points are available: the 12 map catalog entries,
the sunken-ship story, Ms008's MVP challenge, and Endless Tower. Story players
make their own dialogue and promotion choices; enemy deaths and final success
are confirmed by the host. Tower parties start at floor one with a shared seed
and the lowest floor limit unlocked by their characters. Each browser retains
its own tower choices and receives the native floor points. Co-op does not write
a solo tower replay checkpoint; same-tab reconnection is the recovery path.

The host's browser runs the shared battle. Keep its tab open and visible.
Only a host outage pauses all active players. A guest outage removes that
player's combat avatar, reserves the seat for 60 seconds and lets everyone else
continue, including when only the host remains. Reconnection catches up the
guest's battle clock, confirmed rewards, enemies and pickups without stopping
the other players. A guest leaving or failing to reconnect removes only that
seat. A host leaving, failing to reconnect, or a Railway restart ends the run.
Refreshing a tab cannot restore its in-memory co-op world.

The service exposes `wss://ro-survivors-github-page-production.up.railway.app/coop/v1`.
`/coop/healthz` reports supported protocols, maps, capacity and reconnect behavior.
Protocol three carries map admission, town gathering and individual guest
recovery. Versions one and two remain compatible during deployment; all players
in a party must use the same protocol version. Older version-two parties retain
their original all-party pause behavior until everyone updates the game.

Resume tokens are random and kept only in the open tab; the server indexes
hashed tokens in process memory. Passwords are salted PBKDF2 hashes. The battle
journal is bounded to 4 MiB and 12,000 packets per new party. No journal or
password is logged. If a guest's required history is unavailable, only that
seat is removed; the remaining party continues. Character saves and account
credentials are never uploaded to this gateway.

For development run `npm ci`, `npm test`, then the two browser tests:
`node tests/standalone-coop-browser.mjs` and
`node tests/standalone-coop-maps-browser.mjs`. Fork publication requires both
browser suites before GitHub Pages deploys.
