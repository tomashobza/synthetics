#!/bin/sh
# Builds the CI image, pushes it to the account registry and prepares it for runners.
# Usage: image/push.sh <tag>. Then put the printed digest in src/pipeline.ts and `npx wrangler deploy`.
set -eu
tag=${1:?usage: image/push.sh <tag>}
account=8c27781009621cb0d142d841bd33a911
name=cf-workflows/py-feedhub-ci:$tag
cd "$(dirname "$0")"
# note: runners are x86_64 only; this Mac builds arm64 by default
docker build --platform linux/amd64 --provenance=false --sbom=false -t "$name" .
npx wrangler containers push "$name"
digest=$(docker buildx imagetools inspect "registry.cloudflare.com/$account/$name" --format '{{.Manifest.Digest}}')
image="registry.cloudflare.com/$account/cf-workflows/py-feedhub-ci@$digest"
token=$(npx wrangler auth token 2>/dev/null | tail -1)
# issue: runners report "Image not found" until the image is prepared, and wrangler has no command for it
tries=0
until curl -sf -X POST "https://api.cloudflare.com/client/v4/accounts/$account/containers/image-preparations" \
  -H "authorization: Bearer $token" -H 'content-type: application/json' -d "{\"image\":\"$image\"}" | grep -q '"ready"'; do
  tries=$((tries + 1)); [ "$tries" -lt 30 ] || { echo "image not ready after 5 min" >&2; exit 1; }
  sleep 10
done
echo "ready: $digest"
