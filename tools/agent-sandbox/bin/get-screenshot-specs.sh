#!/bin/sh
set -eu
container=${1:?Usage: get-screenshot-specs.sh CONTAINER_NAME [DESTINATION]}
destination=${2:-./screenshot-specs}
mkdir -p "$destination"
docker cp "$container:/exchange/out/screenshots/." "$destination/"
echo "Retrieved screenshot specs in $destination" >&2
