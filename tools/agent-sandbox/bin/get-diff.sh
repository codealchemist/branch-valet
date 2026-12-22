#!/bin/sh
set -eu
container=${1:?Usage: get-diff.sh CONTAINER_NAME [OUTPUT_FILE]}
output=${2:-./agent.patch}
docker cp "$container:/exchange/out/changes.patch" "$output"
echo "Saved requested diff to $output" >&2
