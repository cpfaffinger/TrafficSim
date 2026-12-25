# TrafficSim on oracle0

Compose project `/etc/docker/compose/trafficsim` (this repository's files plus `docker-compose.yml`, `.env`
and `data/`), started by `docker-compose@trafficsim`, published on `127.0.0.1:33007` and served by the host
nginx as `trafficsim.gleesh.net` behind the Cloudflare proxy.

This is the only installation: production and development at once, rolling from `main`. There is no staging and
no automatic deployment, a push changes nothing here.

- `docker-compose.yml` goes to the project root on the server. Do not copy the repository's `compose.yaml`:
  Compose would prefer it.
- `.env` (mode 600) needs `POSTGRES_PASSWORD` and `TRAFFICSIM_HTTP_PORT=33007`.
- `data/cache` and `data/osm` must be writable for uid 1654 (the app user of the .NET images).
- Update: copy the files, `docker compose build`, `systemctl reload docker-compose@trafficsim`.
- After an update check `/readyz`. Roll out only commits with green CI.
- Stored imports are never recompiled: after a change to the network compiler, import an area again to use it.
- Build before starting the unit: it gives up after 180 s.
