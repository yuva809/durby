# ADR 0034: Branch environments and building on the server

- Status: accepted (2026-11-12), amended 2026-11-18 (see [Amendment](#amendment-2026-11-18-main-only)), amended
  2026-12-08 (see [Amendment](#amendment-2026-12-08-development-first): the 2026-11-18 amendment no longer applies),
  amended 2026-12-11 (see [Amendment](#amendment-2026-12-11-release-branches): release branches with selected PRs),
  amended 2026-12-31 (see [Amendment](#amendment-2026-12-31-ci-is-back): CI is back and gates the deploy, replacing
  decision 4)
- Date: 2026-11-12
- Step: hosting. Amends [ADR 0004](0004-staging-deployment.md) decision 1 ("the server never builds images") and replaces the
  CI workflow of [ADR 0003](0003-continuous-integration.md).

## Context

There was one hosted environment: staging, deployed from `main` by GitHub Actions. The images were built in Actions,
pushed to GHCR and pulled by the server. Two things changed:

- the team works on a `development` branch that needs its own hosted environment, separate from production;
- GitHub Actions minutes are no longer available, so a deploy must not depend on Actions or on a registry push.

## Decisions

1. **One environment per long-lived branch, both on the same server.** Branches map to environments like this:

   | Branch        | Environment | Directory, compose project    | Domain               |
   | ------------- | ----------- | ----------------------------- | -------------------- |
   | `main`        | production  | `/opt/durby`, `durby-staging` | `staging.durby.tech` |
   | `development` | dev         | `/opt/durby-dev`, `durby-dev` | `dev.durby.tech`     |

   `staging.durby.tech` keeps its name and data and now serves production. Both stacks run from the same
   `infra/staging/` files and differ only in their `.env`, never in code. Each has its own Postgres, Redis, volumes,
   secrets, Mailpit and backups, so a dev deploy can't touch production data.

   - **One edge.** Only one Caddy can own ports 80/443, so production's Caddy serves both stacks. The dev stack sets
     `EDGE=false`: `bin/dc` leaves out the `edge` profile, so it has no Caddy. Its site is
     `/opt/durby/caddy/extra/dev.caddy`, written by `bin/add-stack.sh` and imported by the Caddyfile
     (`import extra/*.caddy`); deploys never remove it.
   - **Shared network.** Caddy reaches each stack's api and web over the external network `durby-shared-edge`, by
     unique aliases (`prod-api`, `dev-web`, …, from `SHARED_ALIAS`). The plain service names `api`/`web` exist on
     that network for both stacks, so nothing dials them there: Caddy and web's `API_URL` use the aliases. Postgres,
     Redis and Mailpit stay on each stack's internal networks.
   - **No shared names.** The dev `.env` sets its own project name (`COMPOSE_PROJECT_NAME=durby-dev`), Mailpit UI port
     (8026), image prefix (`local/durby-dev`, so neither stack's image cleanup deletes the other's releases), Storage
     Box folder (`durby-development`) and backup timer (`durby-backup-dev`, 03:30).
   - **Memory.** Postgres limits are `.env` overrides; the dev stack uses half of production's. Two stacks plus a
     build on the server need about 8 GB, so the server should be resized to that (Hetzner CPX32).

2. **Code reaches production through `development`.** Feature branches merge into `development` (the dev stack).
   A production release is a merge of `development` into `main`. The expand/contract migration rule (ADR 0004)
   still applies: production can be a few releases behind dev.

3. **`bin/release.sh` builds on the server.** It reads `DEPLOY_BRANCH` from `.env` and refuses another branch unless
   given `--force-branch`. It then:

   1. fetches the branch into `/opt/durby/src` and detaches it at the head;
   2. builds the three images with `docker build`, using the targets and `APP_VERSION` of the deploy workflow,
      tagged `<IMAGE_PREFIX>-<image>:<sha>`;
   3. copies the commit's `infra/staging` files into `/opt/durby`;
   4. runs `bin/deploy.sh <sha>`.

   `deploy.sh` is unchanged. It pulls only images that are missing, so locally built images are used as they are,
   and migrations, health checks, automatic rollback and image retention work as before.

4. **No CI pipeline; deploy on every push.** `ci.yml` (ADR 0003) and `deploy-staging.yml` are removed. The one
   workflow, `.github/workflows/deploy.yml`, runs on every push to `main` or `development` (and by hand). It SSHes to
   the server as `deploy` with the existing `STAGING_SSH_*` secrets, uploads `infra/staging/bin` into the branch's
   stack (`/opt/durby` or `/opt/durby-dev`), runs `bin/release.sh` there and checks `/api/v1/health`. Without
   Actions, the same `bin/release.sh` is run by hand.

## Consequences

- A deploy takes several minutes of CPU on the server it deploys to. The Next.js build is the heaviest part, and
  the 2 GB swap from `server-setup.sh` covers its peak. The running release keeps serving during the build.
- Nothing runs lint, typecheck, tests or the format check automatically any more. Run `pnpm lint && pnpm typecheck && pnpm test` before
  merging into `development` or `main`.
- There is no registry copy of a release. Rollback uses the last 5 releases' images kept on the host
  (`deploy.sh --skip-migrations <sha>`). An older release must be checked out in `/opt/durby/src` and built by hand
  (docs/ops/deploy.md → Rollback).

## Amendment (2026-11-18): main only

The `development` branch and the dev stack (decision 1's second row, decision 2) are not in use. There is one hosted
environment, production, deployed from `main` at `app.durby.tech` (`staging.durby.tech` redirects there, ADR 0039).

1. **Feature branches merge straight into `main`.** There is no `development` branch for now, so decision 2 ("code
   reaches production through `development`") is suspended.
2. **Every merge to `main` is a production release.** `.github/workflows/deploy.yml` deploys it as in decision 4.
   Its `development` trigger stays, unused, so a dev stack can come back without a workflow change.
3. **The checks run locally, before the merge.** Nothing runs them on GitHub (decision 4). Run
   `pnpm lint && pnpm typecheck && pnpm test` locally in Docker and merge only when all three pass.
4. **A staging stack can be added later** (for example at `staging.durby.tech`, which today only redirects). It
   would come back as the second row of decision 1, with its own `.env`, data and backups, and `main` would then
   deploy there first. That needs its own ADR.

Decisions 3 and 4 (building on the server, deploy on push) are unchanged.

## Amendment (2026-12-08): development first

The dev stack is back, and the 2026-11-18 "main only" amendment no longer applies. Since 2026-12-01 the dev stack
runs on its own server (`DEV_SSH_*` secrets, docs/ops/deploy.md → Environments and branches), with its own Postgres,
Redis, volumes and backups. A dev deploy can't touch production data.

1. **Code reaches production through `development` again (decision 2).** Feature branches branch from `development`
   and their pull requests target `development`. A merge there deploys `dev.durby.tech`. Nothing is merged straight
   into `main`.
2. **A production release is a merge of `development` into `main`**, made once the change works on dev. That merge
   deploys `app.durby.tech` (decision 4). Production may be a few releases behind dev, so migrations stay
   expand/contract (ADR 0004).
3. **The checks still run locally** before each merge into `development` or `main`
   (`pnpm lint && pnpm typecheck && pnpm test`). Nothing runs them on GitHub.
4. **A fix made on `main` by exception** (an urgent production fix) is merged back into `development` straight away,
   so the two branches never hold different versions of the same change.

Decisions 1 (one stack per long-lived branch), 3 and 4 are unchanged. The dev stack's own server replaces decision 1's
"both on the same server".

## Amendment (2026-12-11): release branches

`development` can hold work that isn't ready for production (not yet checked on dev, or waiting for a decision) next to
work that is. A merge of `development` into `main` would release both, so a release may instead carry selected pull
requests.

1. **A release branch is allowed when `development` holds work that isn't ready.** It is cut from `main` and named
   `release/<what>`. Only the chosen pull requests are copied onto it, each by its merge commit
   (`git cherry-pick -m 1 -x <merge commit>`, so each commit names where it came from). Feature branches still never
   merge into `main`.
2. **Each chosen pull request must stand alone.** Before the release, check that none depends on the work left behind:
   imports, migrations, shared types and schemas, label keys, test files. If one does, it stays out (or the release
   waits); it is not patched to fit.
3. **The same checks as any release:** `pnpm lint && pnpm typecheck && pnpm test`, the format check and the full e2e
   suite run on the release branch. The pull request `release/<what>` → `main` is merged only once someone has
   checked it.
4. **Nothing is lost afterwards.** After the release, `main` holds copies of commits that `development` has under other
   hashes, and `development` holds the work left behind. Merge `main` back into `development` straight away (as for a
   fix on `main`, decision 4 of the 2026-12-08 amendment) with a real merge, never a squash or rebase, keeping both
   sides in any conflict. The next normal release is again a merge of `development` into `main`, which brings the
   work left behind. Before that merge, `git diff main development` must show only that work.

## Amendment (2026-12-31): CI is back

Decision 4 removed CI because the GitHub Actions minutes had run out. Since then nothing checked the code between a
merge and a deploy. CI is restored, and this amendment replaces decision 4 and every "nothing runs them on GitHub"
above.

1. **`ci.yml` runs on every pull request and on every push to `main` or `development`**, with the same three jobs as
   before: format check, lint, typecheck, tests and build; the three Docker images; the Playwright suite.
2. **A push deploys only when all three pass.** The deploy is the last job of the CI run and calls `deploy.yml`. It is
   not a `workflow_run` trigger: GitHub runs those only from the default branch's copy of the workflow, so
   `development` would have stopped deploying until the change reached `main`.
3. **The server deploys the commit CI checked**, not whatever the branch head is by then: the workflow runs
   `bin/release.sh --commit <sha>`. A commit older than the deployed one is skipped, so re-running an old CI run never
   rolls back.
4. **By hand, without CI:** Actions → **Deploy** → _Run workflow_, or `bin/release.sh` on the server. For emergencies
   and `.env` changes.

The server still builds its own images (decision 3). Consequences: a deploy waits for CI, a flaky test can hold up a
release (re-run the failed job, or deploy by hand), and CI uses Actions minutes. When the minutes run out, neither CI
nor the deploy workflow runs; `bin/release.sh` on the server still works.
