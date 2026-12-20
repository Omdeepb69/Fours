#!/usr/bin/env bash
# ./live.sh start [--local] | stop | status | logs [service] | remove <film id>
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
PID=.ngrok.pid

[[ -f .env ]] || { echo "Run ./setup.sh first: there is no server/.env yet."; exit 1; }
setting() { sed -n "s/^$1=//p" .env | tail -1; }
PORT=$(setting EDGE_PORT); PORT=${PORT:-8091}

# ngrok may be a wrapper around the real program: setsid gives them one process group, so look for the group.
running() { [[ -f $PID ]] && pgrep -g "$(cat $PID)" ngrok >/dev/null; }
address() { grep -oE 'url=https://[^ ]+' .ngrok.log 2>/dev/null | tail -1 | cut -d= -f2-; }

case "${1:-}" in
  start)
    echo "Starting the services..."
    docker compose --progress quiet up -d --wait --remove-orphans
    if [[ ${2:-} == --local ]]; then
      echo "Running on this computer only: http://localhost:$PORT"
      exit 0
    fi
    if ! running; then
      : > .ngrok.log
      setsid nohup ngrok http "127.0.0.1:$PORT" --log "$PWD/.ngrok.log" --log-format logfmt >/dev/null 2>&1 &
      echo $! > $PID
      for try in $(seq 75); do
        if [[ -n $(address) ]]; then break; fi
        if ((try > 10)) && ! running; then break; fi
        sleep 0.2
      done
    fi
    if [[ -z $(address) ]]; then
      echo "The tunnel didn't open. ngrok says:"
      grep -E 'lvl=(eror|crit)' .ngrok.log | tail -3 || true
      exit 1
    fi
    echo "Public address: $(address)"
    if [[ -z ${FOURS_SETUP:-} ]] && ! grep -qF "\"$(address)\"" ../web/public/config.json; then
      echo "The website points somewhere else. Put this address in web/public/config.json, commit, and run ./publish.sh."
    fi ;;
  stop)
    if running; then kill -- "-$(cat $PID)"; fi
    rm -f $PID
    docker compose stop ;;
  status)
    docker compose ps --format '{{.Service}}: {{.Status}}'
    if running; then echo "Public address: $(address)"; else echo "The tunnel is off."; fi ;;
  logs)
    docker compose logs --tail 100 -f ${2:+"$2"} ;;
  remove)
    id="${2:-}"
    [[ $id =~ ^[A-Za-z0-9_-]{11}$ ]] || { echo "Usage: ./live.sh remove <film id>, the 11 characters at the end of its address"; exit 2; }
    # Database first, so the film leaves the site even if deleting its files is interrupted.
    docker compose exec -T db psql -qU app -d app -v ON_ERROR_STOP=1 \
      -c "BEGIN; DELETE FROM transcoder.jobs WHERE video_id = '$id'; DELETE FROM api.videos WHERE id = '$id'; COMMIT;"
    docker compose exec -T api python - "$id" <<'PY'
import os, sys
import boto3
s3 = boto3.client("s3", endpoint_url=os.environ["MEDIA_ENDPOINT"], region_name=os.environ["MEDIA_REGION"],
                  aws_access_key_id=os.environ["MEDIA_ACCESS_KEY"], aws_secret_access_key=os.environ["MEDIA_SECRET_KEY"])
count = 0
for page in s3.get_paginator("list_objects_v2").paginate(Bucket="videos", Prefix=f"{sys.argv[1]}/"):
    for item in page.get("Contents", []):
        s3.delete_object(Bucket="videos", Key=item["Key"])
        count += 1
print(f"Removed {count} files.")
PY
    ;;
  *) sed -n '2s/^# //p' "$0"; exit 2 ;;
esac
