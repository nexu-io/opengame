#!/bin/sh
set -eu

# Only the internal SDK scope uses this registry. Keep its URL out of npm's
# command line and the generated node_modules/.package-lock.json in images.
node -e '
  const value = process.env.OPENGAME_NPM_REGISTRY;
  const url = value && URL.canParse(value) && new URL(value);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash || /\s/.test(value)) {
    console.error("Set OPENGAME_NPM_REGISTRY to the credential-free HTTPS URL supplied by the cloud maintainer.");
    process.exit(1);
  }
'
exec env "npm_config_@powerformer-internal:registry=$OPENGAME_NPM_REGISTRY" \
  npm ci --omit-lockfile-registry-resolved --no-audit --no-fund "$@"
