# Player-created town rooms

This service also hosts private two-to-four-player co-op at `/coop/v1`.
`/coop/healthz` reports all supported battle entries and reconnect behavior.
The gateway enforces passwords, server-assigned IDs, party isolation, map
admission, bounded packet rates and host authority. The host simulates combat.

New parties use protocol three. Guests have a 60-second recovery seat while
others continue; only host outages pause the active party. Guest departure or
expiry removes only that seat. A host departure, expiry or server restart ends
the run. Parties can gather privately in Prontera and stay together between
maps. Rooms, password hashes, resume tokens and bounded replay journals remain
in memory. The existing town-chat-room disconnect behavior is unchanged.
See [this fork's setup](../../docs/railway-fork.md#private-co-op).

The existing Supabase connection continues to carry plaza movement, general chat
and encrypted whispers. This small service enforces player-created room
membership, passwords, capacity and host controls. It has no database credentials
and does not access character saves or other application data.

Each WebSocket proves possession of the town's existing ephemeral ECDH key by
decrypting a fresh challenge. Display names remain guest aliases. Private-room
passwords are salted PBKDF2-SHA256 hashes (600,000 iterations) in process memory;
messages are sent only to the sockets currently admitted to that room. Messages
and passwords are never written to logs or persistent storage. WSS protects the
connection; room messages are visible to the service, unlike the separate
end-to-end encrypted whisper feature. A modified website can still intercept its
own visitors' input and received messages.

Rooms close when the host leaves or disconnects. A backend restart closes its
rooms, while the general plaza stays independent. A frontend-only deployment
does not restart this service.

## Local development

Run `npm ci`, then `npm run start:rooms`. The WebSocket endpoint is
`ws://127.0.0.1:8899/town-rooms/v1`; health is available at
`http://127.0.0.1:8899/town-rooms/healthz`. The browser permits plain WS only for
local loopback development. Run `npm run test:rooms` for server and browser tests.
When previewing against the local room service, launch the game with
`python3 serve_local.py --rooms-url ws://127.0.0.1:8899/town-rooms/v1` so its local
content-security policy allows exactly that loopback service origin.

## Deployment

Set `ROOMS_PROXY_NETWORK` to the existing reverse proxy's Docker network, and set
`ROOMS_VERSION` to the source revision. Build and start with
`docker compose -f services/town-rooms/compose.yml up -d --build`.
Only the reverse proxy network is exposed; do not publish the container port.
The container has a 256 MB memory limit and a 0.75 CPU limit.

Add this handler before the proxy's existing catch-all handler, keeping the
existing default upstream:

```caddyfile
handle /town-rooms/* {
    reverse_proxy ro-town-rooms:8899 {
        header_up -Cookie
        header_up -Authorization
        header_up -apikey
        header_up X-Ro-Client-IP {remote_host}
        stream_close_delay 5m
    }
}
```

The service trusts `X-Ro-Client-IP` only with `TRUST_PROXY=1`. The reverse proxy
must replace that header, and the port must remain internal.
Prefer a dedicated internal Docker network shared only with the reverse proxy.
The room handler removes unrelated cookies and API credentials before proxying.
Configure
`standalone-town-config.json`'s `roomsUrl` with the public WSS endpoint. `room`
also scopes this room directory, so forks sharing the default scope see the same
rooms. No Supabase Data API permissions need to be broadened.
