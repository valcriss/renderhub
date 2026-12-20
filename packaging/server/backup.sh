#!/bin/sh
# Cold backup of a RenderHub stack: database and stored files, taken while nothing writes.
# Usage: backup.sh <compose-project> <destination-folder>
# The server is unavailable during the copy. Secrets are NOT part of the backup (docs/84).
set -eu
# Git Bash on Windows would rewrite the paths given to containers.
export MSYS_NO_PATHCONV=1
project=${1:?project}
destination=${2:?destination folder}
umask 077

container() {
  found=$(docker ps -aq --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$1")
  [ -n "$found" ] || { echo "no container for the service $1 of $project" >&2; exit 1; }
  echo "$found"
}
server=$(container server)
postgres=$(container postgres)
rustfs=$(container rustfs)

[ ! -e "$destination" ] || { echo "$destination already exists" >&2; exit 1; }
mkdir -p "$destination"
destination=$(cd "$destination" && pwd)
helper=$(docker inspect --format '{{.Config.Image}}' "$postgres")

restart() { docker start "$rustfs" "$server" >/dev/null; }
trap restart EXIT
trap 'exit 1' INT TERM
docker stop "$server" "$rustfs" >/dev/null

docker exec "$postgres" pg_dump -U renderhub -Fc renderhub > "$destination/database.dump"
docker run --rm --volumes-from "$rustfs:ro" --entrypoint tar "$helper" -cf - -C /data . > "$destination/objects.tar"
{
  echo "date=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "server_image=$(docker inspect --format '{{.Config.Image}}' "$server")"
  echo "postgres_image=$helper"
  echo "storage_image=$(docker inspect --format '{{.Config.Image}}' "$rustfs")"
} > "$destination/manifest.txt"
(cd "$destination" && sha256sum database.dump objects.tar manifest.txt > SHA256SUMS)
trap - EXIT
restart
tries=0
until [ "$(docker inspect --format '{{.State.Health.Status}}' "$server")" = healthy ]; do
  tries=$((tries + 1))
  [ "$tries" -lt 90 ] || { echo "backup written, but the server is not healthy: see its logs" >&2; exit 1; }
  sleep 2
done
echo "backup written to $destination"
