# ADR-0015: Lean, cost-free CI on GitHub Actions

- Status: Accepted
- Date: 2026-11-14

> **Updated 2026-12-25:** pull-based continuous deployment was given up together with the staging host.

## Context

The repository is public. Standard GitHub-hosted runners are free for public repositories; larger
runners are billed. The project must not cause CI costs (C-34).

## Decision

- Use **only standard runners** (`ubuntu-latest`). No larger runners, no macOS/Windows runners.
- **One workflow** (`ci.yml`) with one job per area (backend, sim-core, frontend), each gated by a
  **path filter** (on `main` diffed against the last commit with green CI, so failed changes are
  re-tested until green), plus a Docker build check that only runs when build-relevant files change on `main`.
- `concurrency` cancels superseded PR runs (never runs on `main`, so no commit stays untested); dependency caching (NuGet, cargo, npm).
- **No scheduled workflows**, no OS/version matrices.
- **Deployment costs no Actions minutes and needs no secrets in GitHub**: commits with green CI are
  rolled out by hand on the host ([deploy/oracle0](../../deploy/oracle0/README.md)).
- Dependabot: monthly, grouped updates only.

## Consequences

- Near-zero CI cost and noise; slightly slower feedback for cross-cutting changes.

## Alternatives considered

- Self-hosted runner on our own server: free compute, but a security risk for a public repository (fork PRs).
