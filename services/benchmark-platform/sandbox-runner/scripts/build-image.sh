#!/usr/bin/env bash
# Build the paper-agent sandbox image from a prepared context.
#
# Usage: scripts/build-image.sh [IMAGE_REF]
#   IMAGE_REF default: paper-agent-sandbox:0.2.2-rc.5
#
# Environment:
#   DSH_DSH_VERSION   locked DSH version to stage (default 0.2.2-rc.5; must stay locked)
#   DSH_INSTALL_SOURCE optional path to an existing npm install directory whose
#                     node_modules/@deepseek-ai/dsh/package.json version matches DSH_DSH_VERSION
#                     (e.g. /home/shenan/.local/tools/dsh-0.2.2-rc.5). When unset, the script runs
#                     `npm install --prefix <context>/dsh-install @deepseek-ai/dsh@<version>
#                     --no-audit --no-fund` on the build host (needs registry access, uses npm cache).
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODULE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$MODULE_DIR/../../.." && pwd)"
IMAGE_REF="${1:-paper-agent-sandbox:0.2.2-rc.5}"
DSH_VERSION="${DSH_DSH_VERSION:-0.2.2-rc.5}"
BUILD_DIR="$MODULE_DIR/target/docker-build-context"

if [ "$DSH_VERSION" != "0.2.2-rc.5" ]; then
  echo "refusing to build sandbox image with unlocked DSH version: $DSH_VERSION (locked: 0.2.2-rc.5)" >&2
  exit 1
fi

rm -rf "$BUILD_DIR"
# prepare-bundle.py recreates the output directory and assembles ./bundle inside it.
PREPARE_OUT="$(python3 "$MODULE_DIR/scripts/prepare-bundle.py" --repo-root "$REPO_ROOT" --out "$BUILD_DIR")"
echo "$PREPARE_OUT"
DIGEST="$(printf '%s\n' "$PREPARE_OUT" | sed -n 's/^bundleDigest=//p')"
if [ -z "$DIGEST" ]; then
  echo "failed to compute bundleDigest" >&2
  exit 1
fi

if [ -n "${DSH_INSTALL_SOURCE:-}" ]; then
  echo "staging DSH $DSH_VERSION from $DSH_INSTALL_SOURCE"
  mkdir -p "$BUILD_DIR/dsh-install"
  cp -a "$DSH_INSTALL_SOURCE/node_modules" "$BUILD_DIR/dsh-install/node_modules"
  if [ -f "$DSH_INSTALL_SOURCE/package.json" ]; then cp "$DSH_INSTALL_SOURCE/package.json" "$BUILD_DIR/dsh-install/package.json"; fi
  if [ -f "$DSH_INSTALL_SOURCE/package-lock.json" ]; then cp "$DSH_INSTALL_SOURCE/package-lock.json" "$BUILD_DIR/dsh-install/package-lock.json"; fi
else
  echo "staging DSH $DSH_VERSION via host npm install into build context"
  npm install --prefix "$BUILD_DIR/dsh-install" "@deepseek-ai/dsh@$DSH_VERSION" --no-audit --no-fund
fi

STAGED_VERSION="$(node -e "console.log(require(process.argv[1] + '/node_modules/@deepseek-ai/dsh/package.json').version)" "$BUILD_DIR/dsh-install")"
if [ "$STAGED_VERSION" != "$DSH_VERSION" ]; then
  echo "staged DSH version mismatch: $STAGED_VERSION != $DSH_VERSION" >&2
  exit 1
fi
# Fix spawn-helper exec bits in the staged tree as well (npm/COPY may drop them).
find "$BUILD_DIR/dsh-install" -name spawn-helper -type f -exec chmod 0755 {} +

cp "$MODULE_DIR/docker/Dockerfile" "$BUILD_DIR/Dockerfile"
cp "$MODULE_DIR/docker/entrypoint.sh" "$BUILD_DIR/entrypoint.sh"
cp "$MODULE_DIR/docker/run-meta.mjs" "$BUILD_DIR/run-meta.mjs"
cp "$MODULE_DIR/docker/probe-selfcheck.mjs" "$BUILD_DIR/probe-selfcheck.mjs"

docker build \
  --build-arg "BUNDLE_DIGEST=$DIGEST" \
  --label "paper-agent.bundle-digest=$DIGEST" \
  --label "paper-agent.dsh-version=$DSH_VERSION" \
  -t "$IMAGE_REF" \
  "$BUILD_DIR"
echo "imageRef=$IMAGE_REF"
echo "imageId=$(docker image inspect --format '{{.Id}}' "$IMAGE_REF")"
echo "dshVersion=$DSH_VERSION"
echo "bundleDigest=$DIGEST"
