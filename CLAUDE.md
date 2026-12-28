# TrafficSim — guide for AI coding agents

Read first: [docs/concept.md](docs/concept.md), [docs/constraints.md](docs/constraints.md),
[docs/adr/README.md](docs/adr/README.md), [CONTRIBUTING.md](CONTRIBUTING.md).

## Layout

| Path | What |
|------|------|
| `backend/` | .NET 10 modular monolith: `Domain` (pure) ← `Application` (ports, use cases) ← `Providers` (ACLs) / `Infrastructure` (PostGIS) ← `Api` (composition root) |
| `sim-core/` | Rust crate, compiled natively for tests and to WASM for the browser worker |
| `frontend/` | Vite + React UI shell, Three.js scene (`src/scene`, imperative), sim worker (`src/sim`) |
| `deploy/oracle0/` | Compose project, nginx vhost and rollout steps of the only installation |
| `docs/` | concept, constraints, roadmap, ADRs |

## Commands

- Backend: `cd backend && dotnet test --solution TrafficSim.slnx` (xUnit v3 on Microsoft.Testing.Platform)
- Sim core: `cd sim-core && cargo test && cargo clippy --all-targets -- -D warnings && cargo fmt --check`
- Frontend: `cd frontend && npm run build:wasm && npm run lint && npm run typecheck && npm test`

## Conventions

- English everywhere. Conventional Commits. Small commits pushed to `main`, referencing issues
  (`Closes #n`); a push deploys nothing by itself.
- After every completed task with green tests, lint, and builds: commit, push to `main`, and deploy
  to `oracle0` (`trafficsim.gleesh.net`) as in [deploy/oracle0](deploy/oracle0/README.md), then
  verify `/readyz`.
- Keep `CLAUDE.md` and `AGENTS.md` synchronized whenever either file changes.
- There is one installation, `trafficsim.gleesh.net` on oracle0: production and development at once,
  rolling from `main`. No staging. Treat its data as production data.
- TDD for logic; no real network calls in tests; fixtures under `tests/**/Fixtures`.
- Provider DTOs stay `internal` inside their adapter; map to canonical domain types.
- The sim core has no I/O, no wall clock, no global RNG; determinism per seed is tested.
- `wasm-bindgen` is pinned to `=0.2.130` in `Cargo.toml`, `Dockerfile` and `ci.yml` — bump together.
- Warnings are errors in .NET (`TreatWarningsAsErrors`) and Rust (`clippy -D warnings`).
