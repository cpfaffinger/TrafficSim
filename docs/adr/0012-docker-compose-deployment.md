# ADR-0012: Docker Compose deployment, bind mounts, single HTTP port, systemd

- Status: Accepted
- Date: 2026-11-14

> **Updated 2026-12-25:** the staging host and its pull-based continuous deployment were given up for a
> single installation. Their scripts are in the Git history.

## Context

The application must be easy to self-host and must run on a shared server
(many other containers, host nginx behind Cloudflare).

## Decision

- **One Compose project** (`compose.yaml` at the repository root) with the services `app`
  (ASP.NET Core serving SPA + WASM + API) and `db` (PostGIS). Optional services (self-hosted Photon,
  Overpass) are added later behind Compose **profiles**.
- **One published port:** `app` publishes `${TRAFFICSIM_BIND:-127.0.0.1}:${TRAFFICSIM_HTTP_PORT:-8080}`.
  The database is internal only.
- **Bind-mounted folders** under `./data` (`postgres/`, `cache/`, `osm/`). Named volumes only through the
  optional override `compose.volumes.yaml`.
- **Multi-stage Dockerfile:** Rust → WASM, Node → SPA, .NET publish, slim ASP.NET runtime as non-root user.
- **One installation**, production and development at once, rolling from `main`: the files in
  `/etc/docker/compose/trafficsim` on oracle0 with `.env` and `data/` next to them, managed by
  `docker-compose@trafficsim` (oneshot unit running `docker compose up -d`). Host nginx vhost
  `trafficsim.gleesh.net` → `127.0.0.1:33007` with the Cloudflare origin certificate.
- **Rollout by hand** of commits with green CI, see [deploy/oracle0](../../deploy/oracle0/README.md).
- The app sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`
  so the simulation worker can use `SharedArrayBuffer`.

## Consequences

- Images are built on the host (no registry credentials needed). Publishing images to GHCR is
  possible later but kept manual (ADR-0015).
- PostgreSQL initialises its bind-mounted directory itself on Linux; on Windows hosts the named-volume
  override is recommended for the database.

## Alternatives considered

- Kubernetes: unnecessary for a single host.
- Named volumes by default: less transparent backups on the shared host.
