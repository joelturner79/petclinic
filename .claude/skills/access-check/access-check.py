#!/usr/bin/env python3
"""Proves the agent can reach each system the team works with, by fetching one real fact
from it, and prints a PASS / FAIL / SKIP table with the fix for anything that failed.

    access-check.py                      every check
    access-check.py ci db metrics        only these
    access-check.py issues --comment "test comment from Claude"
                                         ALSO comments on your newest assigned issue
                                         (outward-facing: only when the user asked)

Checks: issues ci logs metrics db browser confluence
Stdlib only (urllib for Grafana). Shells out to gh, the repo's db-cli.py / confluence.py,
and playwright-cli. Exit code = number of FAILs (SKIP does not count).

Safe fixes it applies by itself, and reports:
  - a GITHUB_TOKEN env var that GitHub rejects is ignored when the keyring login works
  - playwright-cli is installed (npm -g) when missing
Everything else it only diagnoses.
"""
import argparse
import base64
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
APP_URL = os.environ.get("APP_URL", "http://localhost:4200")
CI_WORKFLOW = os.environ.get("CI_WORKFLOW", "ci.yml")
ALL = ["issues", "ci", "logs", "metrics", "db", "browser", "confluence"]

GH_ENV = dict(os.environ)
notes = []          # safe fixes applied, printed under the table


class Skip(Exception):
    pass


class Fail(Exception):
    pass


def run(cmd, env=None, timeout=120, check=True):
    p = subprocess.run(cmd, capture_output=True, text=True, env=env, timeout=timeout, cwd=REPO)
    if check and p.returncode != 0:
        raise Fail((p.stderr or p.stdout).strip().splitlines()[-1] if (p.stderr or p.stdout).strip()
                   else f"{cmd[0]} exited {p.returncode}")
    return p


# ── GitHub ────────────────────────────────────────────────────────────────────────────────
def gh_ready():
    if not shutil.which("gh"):
        raise Fail("gh not installed — brew install gh, then: gh auth login")
    if run(["gh", "auth", "status"], env=GH_ENV, check=False).returncode == 0:
        return
    if "GITHUB_TOKEN" in GH_ENV:
        without = {k: v for k, v in GH_ENV.items() if k != "GITHUB_TOKEN"}
        if run(["gh", "auth", "status"], env=without, check=False).returncode == 0:
            GH_ENV.pop("GITHUB_TOKEN")
            notes.append("GITHUB_TOKEN in your environment is rejected by GitHub; ignored it and used "
                         "your keyring login. Remove it from your shell profile.")
            return
    raise Fail("gh is not logged in — have the user run: ! gh auth login")


def check_issues(args):
    gh_ready()
    out = run(["gh", "issue", "list", "--assignee", "@me", "--state", "open", "--limit", "100",
               "--json", "number,title,createdAt,url"], env=GH_ENV).stdout
    issues = sorted(json.loads(out), key=lambda i: i["createdAt"])
    repo = run(["gh", "repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"],
               env=GH_ENV).stdout.strip()
    if not issues:
        return f"logged in; 0 open issues assigned to you in {repo} — assign one to prove commenting"
    last = issues[-1]
    msg = f"{len(issues)} assigned in {repo}; newest #{last['number']} {last['title'][:50]}"
    if args.comment:
        url = run(["gh", "issue", "comment", str(last["number"]), "--body", args.comment],
                  env=GH_ENV).stdout.strip()
        msg += f" — commented: {url}"
    return msg


def check_ci(args):
    gh_ready()
    runs = json.loads(run(["gh", "run", "list", "--workflow", CI_WORKFLOW, "--status", "completed",
                           "--limit", "1", "--json", "databaseId,conclusion,headSha,createdAt"],
                          env=GH_ENV).stdout)
    if not runs:
        raise Fail(f"no completed run of {CI_WORKFLOW} (set CI_WORKFLOW=<file>.yml)")
    r = runs[0]
    jobs = json.loads(run(["gh", "run", "view", str(r["databaseId"]), "--json", "jobs"],
                          env=GH_ENV).stdout)["jobs"]
    secs = lambda s: (datetime.fromisoformat(s["completedAt"].replace("Z", "+00:00"))
                      - datetime.fromisoformat(s["startedAt"].replace("Z", "+00:00"))).total_seconds()
    steps = [(s["name"], secs(s)) for j in jobs for s in j["steps"]
             if re.search(r"test", s["name"], re.I) and s.get("completedAt") and s.get("startedAt")
             and not re.search(r"install|client|compile", s["name"], re.I)]
    total_job = sum(secs(j) for j in jobs if j.get("completedAt"))
    detail = ", ".join(f"{n.split('(')[0].strip()} {int(t)}s" for n, t in steps)
    return (f"run {r['databaseId']} ({r['conclusion']}, {r['headSha'][:8]}): tests "
            f"{int(sum(t for _, t in steps))}s of {int(total_job)}s — {detail}")


# ── Grafana: logs + metrics ───────────────────────────────────────────────────────────────
def grafana_cfg():
    env = {}
    try:
        env = json.load(open(os.path.join(REPO, ".mcp.json")))["mcpServers"]["grafana"]["env"]
    except Exception:
        pass
    url = os.environ.get("GRAFANA_URL", env.get("GRAFANA_URL", "http://localhost:3300")).rstrip("/")
    user = os.environ.get("GRAFANA_USERNAME", env.get("GRAFANA_USERNAME", "admin"))
    pw = os.environ.get("GRAFANA_PASSWORD", env.get("GRAFANA_PASSWORD", "admin"))
    return url, "Basic " + base64.b64encode(f"{user}:{pw}".encode()).decode()


def grafana(path, params=None):
    url, auth = grafana_cfg()
    full = url + path + ("?" + urllib.parse.urlencode(params) if params else "")
    req = urllib.request.Request(full, headers={"Authorization": auth})
    try:
        return json.load(urllib.request.urlopen(req, timeout=15))
    except urllib.error.URLError as e:
        raise Fail(f"Grafana unreachable at {url} ({getattr(e, 'reason', e)}) — "
                   ".claude/skills/start-stack/start-stack.sh up --grafana")


def datasource(kind):
    for d in grafana("/api/datasources"):
        if d["type"] == kind:
            return d["uid"]
    raise Fail(f"Grafana has no {kind} datasource")


def check_logs(args):
    uid = datasource("loki")
    now = time.time()
    res = grafana(f"/api/datasources/proxy/uid/{uid}/loki/api/v1/query_range", {
        "query": '{service_name=~".+"} |~ "(?i)(error|exception)"',
        "start": int((now - 3600) * 1e9), "end": int(now * 1e9), "limit": 50})["data"]["result"]
    rows = sorted(((int(ts), s["stream"].get("service_name", "?"),
                    s["stream"].get("severity_text") or s["stream"].get("detected_level", ""), line)
                   for s in res for ts, line in s["values"]), reverse=True)
    if not rows:
        any_logs = grafana(f"/api/datasources/proxy/uid/{uid}/loki/api/v1/labels")["data"]
        if "service_name" not in any_logs:
            raise Fail("Loki holds no logs — the backend boots without telemetry when Grafana starts "
                       "after it: start-stack.sh up --grafana restarts it")
        return "no error/exception lines in the last hour"
    shown = "; ".join(f"{datetime.fromtimestamp(t / 1e9):%H:%M:%S} {svc} {lvl} {line[:90]}"
                      for t, svc, lvl, line in rows[:3])
    return f"{len(rows)} error/exception lines in the last hour, newest: {shown}"


def check_metrics(args):
    uid = datasource("prometheus")
    q = ("topk(3, sum by (http_request_method, http_route) (http_server_request_duration_seconds_sum)"
         " / sum by (http_request_method, http_route) (http_server_request_duration_seconds_count))")
    res = grafana(f"/api/datasources/proxy/uid/{uid}/api/v1/query", {"query": q})["data"]["result"]
    if not res:
        raise Fail("no HTTP latency metrics yet — backend must run with telemetry (start-stack.sh up "
                   "--grafana) and serve some requests; metrics export every 60s")
    res.sort(key=lambda r: -float(r["value"][1]))
    return "slowest avg: " + ", ".join(
        f"{r['metric'].get('http_request_method')} {r['metric'].get('http_route')} "
        f"{float(r['value'][1]) * 1000:.0f}ms" for r in res)


# ── DB ────────────────────────────────────────────────────────────────────────────────────
def check_db(args):
    sql = ("select table_name as t, (xpath('/row/c/text()', query_to_xml(format("
           "'select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]"
           "::text::int as n from information_schema.tables where table_schema = 'public' "
           "and table_type = 'BASE TABLE' order by 2 desc limit 5")
    p = run([os.path.join(REPO, ".claude/skills/db-cli/db-cli.py"), "call", "execute_sql", "--json",
             "--params", json.dumps({"sql": sql})], timeout=180, check=False)
    try:
        rows = json.loads(p.stdout)["data"]["statements"][0]["rows"]
    except Exception:
        raise Fail("DB unreachable — start-stack.sh up  (db-cli: "
                   + ((p.stderr or p.stdout).strip().splitlines() or ["no output"])[-1][:120] + ")")
    return "most rows: " + ", ".join(f"{r['t']} {r['n']}" for r in rows)


# ── Browser ───────────────────────────────────────────────────────────────────────────────
def pw(*a, timeout=90):
    return run(["playwright-cli", "-s=access-check", *a], timeout=timeout, check=False)


def check_browser(args):
    if not shutil.which("playwright-cli"):
        run(["npm", "install", "-g", "@playwright/cli@latest"], timeout=300)
        notes.append("installed playwright-cli (npm -g @playwright/cli)")
    try:
        opened = pw("open", APP_URL, timeout=180)
        if opened.returncode != 0:
            raise Fail(f"could not open {APP_URL} — is the frontend up? start-stack.sh up")
        title = pw("--raw", "eval", "document.title").stdout.strip().strip('"')
        pw("goto", APP_URL.rstrip("/") + "/petclinic/owners")
        time.sleep(1)
        owners = pw("--raw", "eval",
                    "document.querySelectorAll('a[href*=\"/owners/\"]').length").stdout.strip()
        console = pw("console").stdout
        errors = sorted(set(re.findall(r"\[ERROR\] (.{0,140})", console)))
    finally:
        pw("close")
    if not owners.isdigit() or int(owners) == 0:
        raise Fail(f"'{title}' loaded but the owners list is empty — is the backend up?")
    msg = f"'{title}' loaded, owners page lists {owners} owners"
    if errors:
        msg += f"; {len(errors)} console error(s): " + " | ".join(e[:100] for e in errors[:2])
    return msg


# ── Confluence ────────────────────────────────────────────────────────────────────────────
def check_confluence(args):
    cli = os.path.join(REPO, ".claude/skills/confluence-cli/confluence.py")
    p = run([cli, "search", "contributor = currentUser() order by lastmodified desc", "-n", "5"],
            timeout=60, check=False)
    out = (p.stderr + p.stdout).strip()
    if "CONFLUENCE_URL is not set" in out or "no credentials" in out:
        raise Skip("no CLI credentials — Cloud: connect 'claude.ai Atlassian' in /mcp and use its "
                   "tools; Data Center: set CONFLUENCE_URL + CONFLUENCE_PAT")
    if p.returncode != 0:
        raise Fail(out.splitlines()[-1][:160] if out else "confluence.py failed")
    lines = [l for l in p.stdout.splitlines() if l.strip()]
    return f"{len(lines)} recent pages you contributed to: " + "; ".join(l[:60] for l in lines[:3])


CHECKS = {"issues": check_issues, "ci": check_ci, "logs": check_logs, "metrics": check_metrics,
          "db": check_db, "browser": check_browser, "confluence": check_confluence}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("checks", nargs="*", metavar="check", help=" ".join(ALL))
    ap.add_argument("--comment", help="post this comment on your newest assigned issue")
    args = ap.parse_args()
    unknown = set(args.checks) - set(ALL)
    if unknown:
        ap.error(f"unknown check(s): {', '.join(sorted(unknown))} — pick from: {' '.join(ALL)}")
    fails = 0
    for name in args.checks or ALL:
        try:
            status, detail = "PASS", CHECKS[name](args)
        except Skip as e:
            status, detail = "SKIP", str(e)
        except Fail as e:
            status, detail = "FAIL", str(e)
            fails += 1
        except Exception as e:   # a check's own bug must not hide the other checks
            status, detail = "FAIL", f"{type(e).__name__}: {e}"
            fails += 1
        print(f"{ {'PASS': '✅', 'FAIL': '❌', 'SKIP': '⏭️ '}[status]} {name:<11} {detail}", flush=True)
    for n in notes:
        print(f"🔧 {n}")
    sys.exit(fails)


if __name__ == "__main__":
    main()
