#!/usr/bin/env bash
# Spike S0: fetch the Trystero 0.27.0 adapter builds and turn each `joinRoom` export into a plain adapter object.
# The only change is the import of `createStrategy` / `createTopicStrategy`, which moves to ../shim.mjs.
set -euo pipefail

version=0.27.0
unset CDPATH
here=$(cd -- "$(dirname -- "$0")" && pwd)
out=$here/adapters
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

rm -rf "$out"
mkdir -p "$out"
for kind in torrent nostr mqtt; do
	mkdir "$tmp/$kind"
	npm pack --silent --pack-destination "$tmp/$kind" "@trystero-p2p/$kind@$version" >/dev/null
	tar -xzf "$tmp/$kind"/*.tgz -C "$tmp/$kind"
	cp "$tmp/$kind/package/dist/index.mjs" "$out/$kind.mjs"
done
cp "$tmp/nostr/package/dist/protocol.mjs" "$out/protocol.mjs"

patch_import() {
	local file=$1 name=$2
	sed -i "s/ $name,//" "$file"
	sed -i "1i import { $name } from \"../shim.mjs\";" "$file"
	[ "$(grep -c "$name" "$file")" -eq 2 ] || {
		echo "unexpected use of $name in $file" >&2
		exit 1
	}
}
patch_import "$out/torrent.mjs" createStrategy
patch_import "$out/nostr.mjs" createTopicStrategy
patch_import "$out/mqtt.mjs" createTopicStrategy
echo "adapters written to $out" >&2
