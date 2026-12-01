---
name: access-check
description: Prove which team systems the agent can actually reach — GitHub issues, CI (GitHub Actions) timings, logs (Loki), metrics (Prometheus via Grafana), the dev Postgres, the app in a browser, Confluence — by fetching one real fact from each, and say exactly what to fix for the rest. Use when asked to check/verify/grant/set up access to these tools, "what can you access", "prove you can reach X", before a task that depends on several of them, or when one of them suddenly fails.
allowed-tools: Bash(.claude/skills/access-check/access-check.py:*)
---

# access-check

```sh
.claude/skills/access-check/access-check.py                 # all 7, ≈20s
.claude/skills/access-check/access-check.py ci metrics      # a subset
.claude/skills/access-check/access-check.py issues --comment "test comment from Claude"
```

| check | proof it fetches | needs |
|---|---|---|
| issues | open issues assigned to you on this repo's GitHub | `gh` logged in |
| ci | how long the test steps took in the last completed `ci.yml` run (`CI_WORKFLOW=` to change) | `gh` |
| logs | error/exception lines from the last hour, newest first | Grafana + Loki |
| metrics | the 3 endpoints with the highest average latency | Grafana + Prometheus |
| db | the tables with the most rows (exact counts) | local Postgres; uses db-cli.py |
| browser | home + owners page render, console errors | frontend + backend; playwright-cli |
| confluence | pages you recently contributed to | `CONFLUENCE_URL` + PAT, else SKIP |

Exit code = number of FAILs. Every FAIL line carries its fix — relay it, don't rediscover.

## Rules

- `--comment` posts on GitHub for everyone to see: pass it **only** when the user asked for
  a test comment. With 0 assigned issues, ask the user which issue to use; never pick one.
- Logs, metrics, DB and browser read the **local** stack. If they fail as unreachable, run
  the `start-stack` skill (`up --grafana`) and recheck — metrics need ~60s of traffic first.
- Confluence **Cloud** goes through the claude.ai Atlassian connector, not this script:
  if `mcp__claude_ai_Atlassian__*` tools are listed, use them for the proof (search
  `contributor = currentUser()`); if not, the user must connect it in `/mcp` — an
  OAuth sign-in only they can finish. The script covers Data Center/Server via confluence-cli.

## Lessons it already encodes

- An invalid `GITHUB_TOKEN` env var overrides a valid `gh` keyring login → ignored, user told.
- No `psql` on the machine → the DB check goes through db-cli.py (same server as `.mcp.json`).
- Missing `playwright-cli` → installed with npm.
- Grafana credentials and URL come from the `grafana` entry in `.mcp.json`.
- Loki empty while Grafana is up → the backend booted before the OTLP collector; restart it.
