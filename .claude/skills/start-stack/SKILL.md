---
name: start-stack
description: Start, check or stop the whole PetClinic locally — Postgres :5432, backend :8080 (+ notification-service :8090), Angular frontend :4200, optionally Grafana LGTM :3300 — with one script that waits until each answers and fixes the usual blockers itself (missing npm packages, default JDK older than 21, Docker not running, backend started before Grafana). Use whenever asked to start/run/restart the app, "bring up the stack", open localhost:4200, or when a task needs the running app, its logs or its telemetry.
allowed-tools: Bash(.claude/skills/start-stack/start-stack.sh:*)
---

# start-stack

```sh
.claude/skills/start-stack/start-stack.sh up              # DB → backend → frontend
.claude/skills/start-stack/start-stack.sh up --grafana    # Grafana first, so the backend exports telemetry
.claude/skills/start-stack/start-stack.sh status          # one line per service + telemetry on/off
.claude/skills/start-stack/start-stack.sh stop            # stops only what this script started
.claude/skills/start-stack/start-stack.sh restart backend # after a Java change; the rest stays up
```

Run it in the foreground: it returns when everything answers (cold start ≈ 1 min, longer
on a first Maven/npm build). Services keep running after it exits; logs and pid files are
in `$TMPDIR/petclinic-stack/<service>.log`. Already-running services of this repo are left
alone, so `up` is safe to repeat.

## Exit codes — what to do

| exit | meaning | you do |
|---|---|---|
| 0 | all up | report `http://localhost:4200` |
| 1 | a service failed | the script printed the error lines and the log path — read the log, diagnose |
| 3 | a port is held by a process **not** from this repo | show the user the PID + command it printed and **ask** before `kill`; then rerun |

Never kill a squatter on your own: it can be a colleague's run, another project, or a
terminal the user still wants.

## Fixed automatically (don't redo by hand)

- `node_modules` missing or older than `package-lock.json` → `npm install`
  (symptom otherwise: *Could not find the '@angular-builders/custom-webpack:dev-server' builder*)
- default `java` older than 21 → picks a JDK 21 for this run only, never edits the profile
  (symptom otherwise: *release version 21 not supported* while installing petclinic-commons)
- `--grafana` with Docker down → launches Docker Desktop (macOS) and waits
- backend started before Grafana → restarted, because it only connects to OTLP :4318 at boot.
  "Ready" for Grafana means the OTLP receiver accepts an export, not just the UI answering.

## Gotchas

- `start-database.sh` wipes the DB on every start — `up` skips it when Postgres is already up,
  so data you created survives a repeated `up`; `stop` + `up` resets it to the seed.
- Probing ports from zsh with `/dev/tcp` always says "closed" (bash-only feature) — use `status`.
- The backend's `/mcp` endpoint (petclinic-mcp server) only connects once the backend is up;
  after `up`, tell the user to reconnect it via `/mcp`.
