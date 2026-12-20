#!/bin/sh
# Restores a backup of backup.sh into an EMPTY stack whose containers exist but whose
# server and storage have never run: `docker compose ... up --no-start`.
# Usage: restore.sh <compose-project> <backup-folder>
# It refuses a database or a storage that already holds something: nothing is overwritten.
set -eu
# Git Bash on Windows would rewrite the paths given to containers.
export MSYS_NO_PATHCONV=1
project=${1:?project}
backup=$(cd "${2:?backup folder}" && pwd)

container() {
  found=$(docker ps -aq --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$1")
  [ -n "$found" ] || { echo "no container for the service $1 of $project" >&2; exit 1; }
  echo "$found"
}
server=$(container server)
postgres=$(container postgres)
redis=$(container redis)
rustfs=$(container rustfs)

(cd "$backup" && sha256sum -c SHA256SUMS >/dev/null) || { echo "the backup is damaged" >&2; exit 1; }
for running in "$server" "$rustfs"; do
  [ "$(docker inspect --format '{{.State.Running}}' "$running")" = false ] || { echo "stop the server and the storage first" >&2; exit 1; }
done
helper=$(docker inspect --format '{{.Config.Image}}' "$postgres")
# The storage image brings empty folders of its own: only a file means it was used.
[ -z "$(docker run --rm --volumes-from "$rustfs:ro" --entrypoint find "$helper" /data -type f)" ] || { echo "the storage is not empty" >&2; exit 1; }

docker start "$postgres" >/dev/null
tries=0
# TCP only: the temporary server of the first initialisation listens on the socket alone.
until docker exec "$postgres" pg_isready -h 127.0.0.1 -U renderhub -d renderhub >/dev/null 2>&1; do
  tries=$((tries + 1))
  [ "$tries" -lt 60 ] || { echo "the database does not start" >&2; exit 1; }
  sleep 1
done
query() { docker exec "$postgres" psql -U renderhub -d renderhub -v ON_ERROR_STOP=1 -Atc "$1"; }
[ "$(query "select count(*) from information_schema.tables where table_schema = 'public'")" = 0 ] || { echo "the database is not empty" >&2; exit 1; }

docker run --rm -i --volumes-from "$rustfs" --entrypoint tar "$helper" -xpf - -C /data < "$backup/objects.tar"
docker exec -i "$postgres" pg_restore -U renderhub -d renderhub --exit-on-error --single-transaction --no-owner < "$backup/database.dump"
# Nobody stays signed in to the console across a restoration.
query 'delete from admin_sessions' >/dev/null

# Redis starts empty: the server rebuilds its queues from the database.
docker start "$redis" "$rustfs" >/dev/null
docker start "$server" >/dev/null
tries=0
until [ "$(docker inspect --format '{{.State.Health.Status}}' "$server")" = healthy ]; do
  tries=$((tries + 1))
  [ "$tries" -lt 90 ] || { echo "the server is not healthy: see its logs" >&2; exit 1; }
  sleep 2
done
docker exec -w /app "$server" npm run --silent verify:storage -w @renderhub/server

echo "restored. What was revoked after the backup is valid again, review it now:"
query "select 'active API keys: ' || count(*) from api_keys where revoked_at is null
  union all select 'active OAuth grants: ' || count(*) from oauth_grants where revoked_at is null
  union all select 'active worker credentials: ' || count(*) from worker_credentials where revoked_at is null"
