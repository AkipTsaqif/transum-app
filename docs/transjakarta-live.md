# Experimental live Transjakarta buses

The feature is on `feat/transjakarta-live`. Transjakarta is the landing view. Once the live service is configured, bus display starts enabled without selecting a route. Deployment flags remain disabled in the example configuration until explicitly enabled. Static GTFS, station search and other operators are unchanged.

## Local use

Set these Next.js variables in `.env.local`, then restart `npm run dev`:

```dotenv
NEXT_PUBLIC_LIVE_ENABLED=true
NEXT_PUBLIC_LIVE_BASE_URL=http://127.0.0.1:8787
```

Add the sidecar settings to the same `.env.local`:

```dotenv
TJ_LIVE_ENABLED=true
TJ_LIVE_ALLOWED_ORIGIN=http://localhost:3000
```

Run the sidecar from the repository root, in a separate terminal:

```bash
npm run live   # or: bun live
```

The sidecar loads `.env.local` then `.env` itself (`live/env.ts`); variables already set in the shell win, so `TJ_LIVE_ENABLED=false npm run live` still disables it. Its startup log prints `enabled`, `allowedOrigin` and the env files it read. `"enabled":false` means every `/live/vehicles` request answers 503.

Open the map: **Transjakarta** is selected and **Bus langsung** starts on. Without a route selection, the server streams only buses inside the current map viewport; panning/zooming updates that scope after movement settles. Selecting a Transjakarta route narrows the stream to that corridor; clearing it restores the viewport scope. Jakarta's all-modes view also supports live buses; selecting another operator suspends them. The live toggle remains available without a selected route, and an explicit opt-out persists across route changes for this session.

Each bus is a route-code badge in the baked GTFS route colour, with contrasting text and a small heading arrow outside the box; no fleet number on the map. Tap a badge or expand **Daftar bus** to choose one using an accessible list. Its detail card shows fleet identity, destination, current/next stop and receipt age—not verified GPS measurement age. No ETAs or occupancy claims are shown.

Markers glide between fixes along the bus's own trip shape, at roughly its measured fix interval (1-6 s), so they trail the newest fix by up to about one interval and are never extrapolated ahead of it. Below zoom12 they snap instead of animating, and any move the shape does not clearly explain falls back to a straight line. Motion runs at up to 60 fps with exact coordinates (no minimum step), and shape geometry is loaded only for visible vehicles, four at a time, with a 30 s cooldown after a failure. See the motion section of `docs/transjakarta-live-frontend.md` for the full contract.

The listener accepts either a known GTFS route ID or a valid viewport bbox (west,south,east,north; at most five degrees per axis), and shares one MQTT client across viewers. `/live/vehicles` without either scope is rejected; it does not expose an unrestricted fleet response. The last viewer leaving stops upstream after ten seconds. Upstream is `mqtts://mqtt.transjakarta.co.id:8883` (verified 2026-12-18; the older `wss://mqtt.tj.co.id:8084/mqtt` host no longer resolves). `/live/health` reports whether the feature is enabled, viewer count, upstream `status`, `lastMessageAt`, `lastMessageAgeMs` and `lastFailure`; health checking does not start the broker connection. A failure keeps its short reason (error code or message, never a payload) in both the logs and health, so a dead upstream cannot look healthy.

## Data safeguards

- Reject zero/nonfinite/outside-network raw coordinates; independently validate snapped coordinates and require they are within500m of raw GPS.
- Do not round route codes or guess unmatched aliases.
- Source `timestamp` seconds/milliseconds normalize to epoch ms. Equal/older timestamps do not refresh marker TTL. No `last_update` or ETA units are assumed.
- Relative source progression can establish a per-vehicle clock offset. This does NOT prove true observation age: an old queued stream can advance too. The card marks uncertain or adjusted clocks. No blanket timezone correction.
- Fade at30s and remove at90s without new advancing observations. These are operational UI thresholds, not an upstream SLA. Hidden browser tabs close SSE but retain the last positions in memory. On return the UI shows cached positions while reconnecting; their ages include time spent hidden or asleep. An empty connecting snapshot does not clear them, but the next live snapshot replaces them, even when empty. No position history is persisted.
- Only latest state retained in bounded memory; no track history, raw payload archive, guest tokens or private user fields. Route badges use trusted GTFS names/colours and never arbitrary upstream CSS or image URLs.
- Sidecar outputs at most one filtered snapshot/second. Slow clients have bounded write buffering; viewer cap200. MQTT retries back off to30s with jitter. Only SUBACK acceptance marks the feed connected.

## VPS setup

Run exactly one persistent sidecar per upstream fleet subscription; scale downstream fan-out deliberately, not by spawning more upstream subscribers. Supervise it with Docker Compose (`Dockerfile.live`, `docker-compose.live.yml`) or systemd. Production must have an exact `TJ_LIVE_ALLOWED_ORIGIN` matching the public site origin. Point `NEXT_PUBLIC_LIVE_BASE_URL` at the HTTPS sidecar origin at **build time**, and enable the UI only after access and republication terms are confirmed. Full steps: `docs/transjakarta-live-deploy.md`.

Example nginx location inside the same HTTPS server block:

```nginx
location /live/ {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header Host $host;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 75s;
}
```

Do not expose port8787 directly. Add edge connection/rate limits and TLS. An allowed Origin is browser hygiene, not authentication; public access control must be configured at the reverse proxy if required. Set OS connection/memory limits and monitor reconnect rate before public deployment.

## Access and licence

The endpoint accepts a credential-free MQTT client with a `mqttjs_` client ID. That is observed behavior, not an official availability promise or a redistribution grant. The official CC BY4.0 statement on the PPID site explicitly names **GTFS Static**. No equivalent MQTT reuse terms were located. This feature must not imply the realtime stream is CC BY4.0 or officially endorsed. Do not enable public redistribution solely because a connection works.

## Verification

```bash
npm run test:live
npx tsx --test utils/*.test.ts live/*.test.ts
npx tsc --noEmit
```

See `specs/archive/spikes/SPIKE-transjakarta-live.md` for measured sample limits and `specs/PLAN_TRANSJAKARTA_LIVE.md` for scope.
