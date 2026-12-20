#!/usr/bin/env bash
# Sets up Fours on this computer: checks the tools, creates passwords, builds and starts the server.
# Safe to run again. It never replaces existing passwords or deletes films.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"

usage() {
  cat <<'TEXT'
Usage: ./setup.sh [--site https://you.github.io] [--local]

  --site   The address your website is served from, without a path.
           The default comes from this repo's GitHub remote.
  --local  Don't open a public tunnel. Use this to try Fours on one computer.
TEXT
}
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }

site="" local_only=false
while (($#)); do
  case "$1" in
    --site) site="${2:-}"; [[ -n $site ]] || fail "--site needs an address."; shift 2 ;;
    --local) local_only=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage; exit 2 ;;
  esac
done

say "1. Checking tools"
for tool in docker openssl curl; do
  command -v "$tool" >/dev/null || fail "$tool is not installed. See \"What you need\" in README.md."
done
docker info >/dev/null 2>&1 || fail "Docker isn't running, or your user may not use it. Try: docker info"
version=$(docker compose version --short 2>/dev/null | sed 's/^v//') || fail "Docker Compose v2 is not installed."
[[ $(printf '%s\n2.24.4\n' "$version" | sort -V | head -1) == 2.24.4 ]] || fail "Docker Compose $version is too old. Fours needs 2.24.4 or newer."
if ! $local_only; then
  command -v ngrok >/dev/null || fail "ngrok is not installed: https://ngrok.com/download. Or run ./setup.sh --local"
  if [[ -z ${NGROK_AUTHTOKEN:-} ]]; then
    config=$(ngrok config check 2>/dev/null | sed -n 's/^Valid configuration file at //p')
    [[ -n $config ]] && grep -q 'authtoken:' "$config" || fail "ngrok isn't logged in. Copy the command from https://dashboard.ngrok.com/get-started/your-authtoken, run it, then run this again."
  fi
fi
command -v node >/dev/null || echo "Note: Node.js is missing. The server doesn't need it, but building the website does."
free_gb=$(df -Pk "$(docker info --format '{{.DockerRootDir}}' 2>/dev/null)" 2>/dev/null | awk 'NR==2 {print int($4 / 1048576)}' || true)
if [[ -n $free_gb ]] && ((free_gb < 10)); then echo "Warning: only $free_gb GB of disk is free for Docker. Plan for 10 GB or more."; fi
echo "Docker Compose $version is fine."

say "2. Settings and passwords"
if [[ -z $site ]] && [[ -f server/.env ]]; then site=$(sed -n 's/^SITE_ORIGIN=//p' server/.env); fi
if [[ -z $site ]]; then
  owner=$(git remote get-url origin 2>/dev/null | sed -nE 's#.*github\.com[:/]([^/]+)/.*#\1#p' | tr '[:upper:]' '[:lower:]')
  [[ -n $owner ]] && site="https://$owner.github.io"
fi
if [[ -z $site ]]; then
  if $local_only; then site="http://localhost:5173"; else fail "I can't tell your website's address. Run: ./setup.sh --site https://you.github.io"; fi
fi
site=$(sed -E 's#^(https?://[^/]+).*#\1#' <<<"$site" | tr '[:upper:]' '[:lower:]')
[[ $site =~ ^https?://[a-z0-9.-]+(:[0-9]+)?$ ]] || fail "\"$site\" isn't a web address like https://you.github.io"

project=${COMPOSE_PROJECT_NAME:-fours}
if [[ -f server/.env ]]; then
  sed -i.bak "s#^SITE_ORIGIN=.*#SITE_ORIGIN=$site#" server/.env && rm -f server/.env.bak
  grep -q '^SITE_ORIGIN=' server/.env || echo "SITE_ORIGIN=$site" >> server/.env
  echo "Kept the passwords in server/.env."
else
  if [[ -n $(docker volume ls -q --filter "label=com.docker.compose.project=$project") ]]; then
    fail "Docker already has Fours data made with other passwords, and server/.env is missing. Put your old server/.env back. To start empty instead: docker volume rm \$(docker volume ls -q --filter label=com.docker.compose.project=$project)"
  fi
  (
    umask 077
    {
      echo "# Made by setup.sh. Keep this file private, and keep a copy: the database only opens with these passwords."
      echo "SITE_ORIGIN=$site"
      echo "JWT_SECRET=$(openssl rand -hex 32)"
      echo "DB_PASSWORD=$(openssl rand -hex 24)"
      echo "MQ_PASSWORD=$(openssl rand -hex 24)"
      echo "COMPOSE_PROJECT_NAME=$project"
      echo "EDGE_PORT=${EDGE_PORT:-8091}"
      echo "GATEWAY_PORT=${GATEWAY_PORT:-8090}"
      echo "MQ_UI_PORT=${MQ_UI_PORT:-15673}"
    } > server/.env
  )
  echo "Created random passwords in server/.env."
fi
echo "The website's address is $site."

say "3. Building (the first time can take several minutes)"
(cd server && COMPOSE_PARALLEL_LIMIT=2 docker compose --progress quiet build)
echo "Built."

say "4. Starting"
if $local_only; then
  server/live.sh start --local
  address="http://localhost:$(sed -n 's/^EDGE_PORT=//p' server/.env)"
else
  FOURS_SETUP=1 server/live.sh start | tee server/setup.log
  address=$(sed -n 's/^Public address: //p' server/setup.log)
  rm -f server/setup.log
fi
code=$(curl -s -o /dev/null -w '%{http_code}' -H 'ngrok-skip-browser-warning: 1' -H "Origin: $site" "$address/api/videos" || true)
[[ $code == 200 ]] || fail "the server started, but $address/api/videos answered $code. Look at: server/live.sh logs"
printf '{ "api": "%s" }\n' "$address" > web/public/config.json
echo "The server answers, and web/public/config.json now points to it."

say "Done"
if $local_only; then
  cat <<'TEXT'
Start the website:
  cd web && npm ci && npm run dev
Then open http://localhost:5173
TEXT
else
  cat <<'TEXT'
Publish the website:
  git add -A && git commit -m "Point the website at my server"
  ./publish.sh
TEXT
fi
