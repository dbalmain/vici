#!/bin/sh
# Pack every published JS package and install the tarballs together in an
# empty project, then import each one. This is what a consumer gets from npm:
# `workspace:*` rewritten to exact versions, only the files in `files`, and
# nothing reachable through the workspace's own node_modules.
#
#   scripts/pack-check.sh [dir]   # tarballs are left in dir (default: a temp dir)
#
# The release workflow publishes the tarballs this leaves behind, so what was
# checked is byte-for-byte what is uploaded.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
if [ -n "${1:-}" ]; then
  out=$1
  mkdir -p "$out"
  keep=1
else
  out=$(mktemp -d)
  keep=0
fi
out=$(cd "$out" && pwd)
packages="js lang-js editor-js markdown-js"

cd "$root"
for dir in $packages; do
  pnpm --dir "$dir" pack --pack-destination "$out" >/dev/null
done

project=$(mktemp -d)
trap 'cd /; rm -rf "$project"; [ "$keep" -eq 1 ] || rm -rf "$out"' EXIT
cd "$project"
printf '{ "name": "pack-check", "private": true, "type": "module" }\n' > package.json
npm install --silent --no-audit --no-fund "$out"/*.tgz

# Every export each package declares, from the installed copy: a subpath the
# tarball does not carry, or one whose imports only resolve in the checkout,
# fails here.
for dir in $packages; do
  node --input-type=module -e "
    const manifest = (await import('$root/$dir/package.json', { with: { type: 'json' } })).default;
    for (const key of Object.keys(manifest.exports)) {
      const spec = manifest.name + key.slice(1);
      if (key.endsWith('.css')) (await import('node:fs')).accessSync(new URL(import.meta.resolve(spec)));
      else if (key.endsWith('.json')) await import(spec, { with: { type: 'json' } });
      else await import(spec);
    }
    console.log('ok  ' + manifest.name + ' (' + Object.keys(manifest.exports).length + ' exports)');
  "
done
