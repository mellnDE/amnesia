#!/bin/sh
# Builds the release bundle for deployment (e.g. Unraid Compose Manager):
#   release/vault-server-<version>-source.tar.gz   – build context (versioned files of HEAD only)
#   release/vault-server-<version>/                 – compose file, ENV template, instructions
set -eu
cd "$(dirname "$0")/.."

VERSION="$(node -p "require('./package.json').version")"
if [ -n "$(git status --porcelain)" ]; then
  echo "Arbeitsverzeichnis enthält nicht committete Änderungen – bitte zuerst committen." >&2
  exit 1
fi

OUT="release/vault-server-$VERSION"
rm -rf "$OUT" "release/vault-server-$VERSION-source.tar.gz"
mkdir -p "$OUT"

git archive --format=tar.gz -o "release/vault-server-$VERSION-source.tar.gz" HEAD
cp docker/unraid/docker-compose.yml docker/unraid/README.md "$OUT/"
cp docker/unraid/.env.example "$OUT/env.example"

echo "Release $VERSION:"
ls -lh "release/vault-server-$VERSION-source.tar.gz" "$OUT"
