#!/usr/bin/env bash
# Brings the whole PetClinic up in the background — DB :5432 → backend :8080 (+ notification
# :8090) → frontend :4200, optionally Grafana LGTM :3300 / OTLP :4318 first — and returns
# once every service answers. Wraps the ./start-*.sh scripts; never replaces them.
#
#   start-stack.sh [up] [--grafana]   start whatever is not already running
#   start-stack.sh status             one line per service
#   start-stack.sh stop               stop what THIS script started (pid files)
#   start-stack.sh restart <service>  e.g. backend after a Java change; keeps the other services
#
# Fixes on its own what is safe: missing frontend packages, a default JDK older than 21,
# Docker Desktop not running, a backend of ours started before Grafana (restarted so it
# exports telemetry). Never kills a process it did not start: a port held by anything
# else ends the run with exit 3 and the PIDs, for a human to decide.
#
# Exit: 0 all up · 1 a service failed (log path printed) · 3 port held by a foreign process
# Bash 3.2 compatible (macOS /bin/bash): no associative arrays, no mapfile.
set -uo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
T="${TMPDIR:-/tmp}"; RUN_DIR="${PETCLINIC_RUN_DIR:-${T%/}/petclinic-stack}"
RUN_DIR="${RUN_DIR%/}"
mkdir -p "$RUN_DIR"
set -m   # each background service in its own process group, so `stop` takes its children too

say() { printf '%s\n' "$*"; }
die() { printf '❌ %s\n' "$*" >&2; exit "${2:-1}"; }

# name:port of every service this script manages
SERVICES="database:5432 backend:8080 notification:8090 frontend:4200 grafana:3300"
port_of() { for s in $SERVICES; do [ "${s%%:*}" = "$1" ] && echo "${s#*:}"; done; }

listener_pids() { lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null | sort -u; }
pid_cwd() { lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -1; }

# A listener is "ours" when it runs from inside this repo (cwd or command line), or is the
# petclinic-lgtm container's port proxy. Everything else is a squatter.
is_ours() {
  local pid="$1" port="$2" cmd cwd
  cmd="$(ps -o command= -p "$pid" 2>/dev/null)"
  cwd="$(pid_cwd "$pid")"
  case "$cwd" in "$REPO"|"$REPO"/*) return 0 ;; esac
  case "$cmd" in *"$REPO"/*) return 0 ;; esac
  if [ "$port" = 3300 ] || [ "$port" = 4318 ]; then
    docker ps --format '{{.Names}}' 2>/dev/null | grep -qx petclinic-lgtm && return 0
  fi
  return 1
}

http_ok() { [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "$1")" = "${2:-200}" ]; }
tcp_open() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }   # bash-only: zsh has no /dev/tcp

ready() {
  case "$1" in
    database)     tcp_open 5432 ;;
    backend)      http_ok http://localhost:8080/api/owners ;;
    notification) tcp_open 8090 ;;
    frontend)     http_ok http://localhost:4200/ ;;
    grafana)      http_ok http://localhost:3300/api/health && ready_otlp ;;
  esac
}
# Grafana's UI answers well before its OTLP receiver does; a backend started in between
# boots without telemetry, so "ready" means an empty OTLP export is accepted.
ready_otlp() { local c; c="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 -X POST \
  -H 'Content-Type: application/json' -d '{}' http://localhost:4318/v1/traces)"; [ "$c" = 200 ]; }

# ── preflight: who holds our ports? ────────────────────────────────────────────────────
preflight() {
  local foreign="" s name port pid
  for s in $SERVICES; do
    name="${s%%:*}"; port="${s#*:}"
    for pid in $(listener_pids "$port"); do
      is_ours "$pid" "$port" && continue
      foreign="$foreign $pid"
      say "⛔ port $port ($name) is held by a process this repo did not start:"
      say "   PID $pid — started $(ps -o lstart= -p "$pid" | xargs)"
      say "   $(ps -o command= -p "$pid" | cut -c1-160)"
    done
  done
  [ -z "$foreign" ] && return 0
  say "Nothing was started. Ask the user before freeing the port(s):  kill$foreign"
  exit 3
}

# ── JDK 21 ─────────────────────────────────────────────────────────────────────────────
java_major() { "$1" -version 2>&1 | sed -n 's/.*version "\([0-9]*\).*/\1/p' | head -1; }
ensure_jdk21() {
  local j="${JAVA_HOME:+$JAVA_HOME/bin/}java" home
  if [ -n "$(command -v "$j")" ] && [ "$(java_major "$j")" -ge 21 ] 2>/dev/null; then return 0; fi
  home="$(/usr/libexec/java_home -v 21 2>/dev/null || true)"            # macOS
  [ -z "$home" ] && for d in /usr/lib/jvm/*21* "$HOME"/.sdkman/candidates/java/21*; do
    [ -x "$d/bin/java" ] && { home="$d"; break; }
  done
  [ -n "$home" ] || die "the backend needs JDK 21+, default is $(java_major "$j"), and no JDK 21 was found"
  export JAVA_HOME="$home" PATH="$home/bin:$PATH"
  say "☕ default JDK is $(java_major "$j") — using $home for this run"
}

# ── frontend packages ──────────────────────────────────────────────────────────────────
ensure_node_modules() {
  local fe="$REPO/petclinic-frontend" stamp="$REPO/petclinic-frontend/node_modules/.package-lock.json"
  if [ ! -f "$stamp" ] || [ "$fe/package-lock.json" -nt "$stamp" ]; then
    say "📦 frontend packages missing or stale — npm install"
    (cd "$fe" && npm install --no-audit --no-fund >"$RUN_DIR/npm-install.log" 2>&1) \
      || die "npm install failed — see $RUN_DIR/npm-install.log"
  fi
}

# ── Docker ─────────────────────────────────────────────────────────────────────────────
ensure_docker() {
  docker info >/dev/null 2>&1 && return 0
  command -v docker >/dev/null || die "Grafana needs Docker, which is not installed"
  [ "$(uname)" = Darwin ] || die "Docker daemon is not running — start it and retry"
  say "🐳 starting Docker Desktop"
  open -a Docker
  wait_until 180 "docker" docker info || die "Docker Desktop did not come up within 180s"
}

wait_until() {   # wait_until <secs> <label> <cmd...>
  local secs="$1" label="$2"; shift 2
  local i=0
  while [ "$i" -lt "$secs" ]; do "$@" >/dev/null 2>&1 && return 0; sleep 1; i=$((i+1)); done
  return 1
}

# ── launching ──────────────────────────────────────────────────────────────────────────
launch() {   # launch <name> <script>
  local name="$1" script="$2" log="$RUN_DIR/$1.log"
  say "🚀 $name → $log"
  ( cd "$REPO" && exec "./$script" ) >"$log" 2>&1 < /dev/null &
  echo $! >"$RUN_DIR/$name.pid"
}

# Waits for the service to answer; fails fast when its script dies or prints ❌.
await() {   # await <name> <secs>
  local name="$1" secs="$2" log="$RUN_DIR/$1.log" pid i=0
  pid="$(cat "$RUN_DIR/$name.pid" 2>/dev/null)"
  while [ "$i" -lt "$secs" ]; do
    ready "$name" && break
    if grep -qE '❌|\[ERROR\]|APPLICATION FAILED TO START' "$log" 2>/dev/null \
       || { [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; }; then
      say "❌ $name failed — last lines of $log:"
      grep -E '❌|\[ERROR\]|ERROR|Caused by|Description:|Action:' "$log" | head -12 | sed 's/^/   /'
      exit 1
    fi
    sleep 1; i=$((i+1))
  done
  [ "$i" -lt "$secs" ] || { say "❌ $name not ready after ${secs}s — see $log"; exit 1; }
  say "✅ $name ready (${i}s)"
}

stop_one() {
  local f="$RUN_DIR/$1.pid" pid
  [ -f "$f" ] || return 1
  pid="$(cat "$f")"
  kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null
  wait_until 30 "$1 exit" sh -c "! kill -0 $pid" || kill -KILL -- "-$pid" 2>/dev/null
  rm -f "$f"
  say "🛑 stopped $1"
}

backend_has_otel() {
  local pid
  for pid in $(listener_pids 8080); do
    ps -o command= -p "$pid" | grep -q 'opentelemetry-javaagent' && return 0
  done
  return 1
}

# ── commands ───────────────────────────────────────────────────────────────────────────
cmd_status() {
  local s name port pids state
  for s in $SERVICES; do
    name="${s%%:*}"; port="${s#*:}"; pids="$(listener_pids "$port" | xargs)"
    if ready "$name"; then state="✅ up"; elif [ -n "$pids" ]; then state="⚠️  port taken, not answering"
    else state="—  down"; fi
    printf '%-13s :%-5s %s %s\n' "$name" "$port" "$state" "${pids:+(pid $pids)}"
  done
  if ready backend; then backend_has_otel && say "telemetry: backend exports to :4318" \
    || say "telemetry: backend NOT exporting (started before Grafana, or without it)"; fi
  say "logs: $RUN_DIR/<service>.log"
}

cmd_stop() {
  local any=""
  for n in frontend backend database grafana; do stop_one "$n" && any=1; done
  [ -n "$any" ] || say "nothing started by this script is running (pid files in $RUN_DIR)"
}

cmd_up() {
  local grafana=""
  for a in "$@"; do case "$a" in --grafana) grafana=1 ;; *) die "unknown option: $a" ;; esac; done
  preflight

  if [ -n "$grafana" ]; then
    if ready grafana; then
      say "✅ grafana already up"
    else
      ensure_docker
      launch grafana start-grafana.sh
      await grafana 240
    fi
  fi

  if ready database; then say "✅ database already up"
  else launch database start-database.sh; await database 600; fi

  if ready backend && [ -n "$grafana" ] && ! backend_has_otel; then
    if [ -f "$RUN_DIR/backend.pid" ]; then
      say "↻ backend was started before Grafana — restarting it so it exports telemetry"
      stop_one backend
    else
      say "⚠️  backend is up without telemetry and was not started by this script — left as is"
    fi
  fi
  if ready backend; then say "✅ backend already up"
  else ensure_jdk21; launch backend start-backend.sh; await backend 600; fi

  if ready frontend; then say "✅ frontend already up"
  else ensure_node_modules; launch frontend start-frontend.sh; await frontend 300; fi

  say ""
  cmd_status
  say ""
  say "🌐 http://localhost:4200"
}

case "${1:-up}" in
  up)     shift || true; cmd_up "$@" ;;
  --*)    cmd_up "$@" ;;
  status) cmd_status ;;
  stop)   cmd_stop ;;
  restart) [ -n "${2:-}" ] || die "restart needs a service: database | backend | frontend | grafana"
          stop_one "$2" || die "$2 was not started by this script — nothing to restart"
          g=""; ready grafana && g=--grafana; cmd_up $g ;;
  -h|--help|help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//' ;;
  *) die "unknown command: $1  (up [--grafana] | status | stop | restart <service>)" ;;
esac
