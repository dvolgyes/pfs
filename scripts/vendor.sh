#!/usr/bin/env bash
# Writes src/vendor/ from pinned upstream sources and refuses any input whose SHA-256 differs from the pin.
# Patches: each Trystero adapter exports its adapter object instead of a finished joinRoom (ADR 0001), the MQTT
# adapter uses native timers (ADR 0004), qrcodegen.ts becomes an ES module without type checking, and the BIP39
# word list becomes a TypeScript array.
set -euo pipefail

trystero=0.27.0
qr_rev=9a217d443937f60cc56c1458c39a211d7f2d3af5
bip_rev=ce1862ac6bcffa1dd20aad858380e51e66e949ea
declare -A pins=(
	[torrent/index.mjs]=592e396cb31577bf4419c06b6e1f19efc1679290f0a28200974e8b9d14e6b593
	[nostr/index.mjs]=013277d10dcb222bb77f37b9a81db2b12ce6d3b10bb7703ca7f68fff4efeab4b
	[nostr/protocol.mjs]=a8372626da28e449d6c99198650138ee416949d7f532dca7b3902ad1469fa4c6
	[mqtt/index.mjs]=cf8e1418898d1a96c39be8fcf7c63539075d021f4dff72be905706d740b43f80
	[core/topic-strategy.mjs]=$(sha256sum node_modules/@trystero-p2p/core/dist/topic-strategy.mjs | cut -d' ' -f1)
	[qrcodegen.ts]=239c01a99206650266402e8fe5dd34739e7d4e7190df215412fa0d3e2365afa2
	[bip39/english.txt]=2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda
)

unset CDPATH
root=$(cd -- "$(dirname -- "$0")/.." && pwd)
out=$root/src/vendor
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

check() {
	local file=$1 key=$2
	local sum
	sum=$(sha256sum "$file" | cut -d' ' -f1)
	[ "$sum" = "${pins[$key]}" ] || {
		echo "pin mismatch for $key: $sum" >&2
		exit 1
	}
}

replace() {
	local file=$1 from=$2 to=$3
	[ "$(grep -cF -- "$from" "$file")" -eq 1 ] || {
		echo "patch anchor not found once in $file: $from" >&2
		exit 1
	}
	FROM=$from TO=$to perl -0pi -e 's/\Q$ENV{FROM}\E/$ENV{TO}/' "$file"
}

[ "$(node -p 'require("@trystero-p2p/core/package.json").version')" = "$trystero" ] || {
	echo "installed @trystero-p2p/core is not $trystero" >&2
	exit 1
}

rm -rf "$out"
mkdir -p "$out/trystero"
for kind in torrent nostr mqtt; do
	mkdir "$tmp/$kind"
	npm pack --silent --pack-destination "$tmp/$kind" "@trystero-p2p/$kind@$trystero" >/dev/null
	tar -xzf "$tmp/$kind"/*.tgz -C "$tmp/$kind"
	check "$tmp/$kind/package/dist/index.mjs" "$kind/index.mjs"
	cp "$tmp/$kind/package/dist/index.mjs" "$out/trystero/$kind.mjs"
done
check "$tmp/nostr/package/dist/protocol.mjs" nostr/protocol.mjs
cp "$tmp/nostr/package/dist/protocol.mjs" "$out/trystero/protocol.mjs"
cp "$tmp/torrent/package/LICENSE" "$out/trystero/LICENSE"
src=$root/node_modules/@trystero-p2p/core/dist/topic-strategy.mjs
check "$src" core/topic-strategy.mjs
cp "$src" "$out/trystero/topic-strategy.mjs"

t=$out/trystero
replace "$t/torrent.mjs" 'import { clearUserIdentity, createRelayManager,' 'import { createStrategy } from "./shim.mjs";
import { clearUserIdentity, createRelayManager,'
replace "$t/torrent.mjs" ' createStrategy,' ''
for kind in nostr mqtt; do
	replace "$t/$kind.mjs" ' createTopicStrategy,' ''
	sed -i '1i import createTopicStrategy from "./topic-strategy.mjs";' "$t/$kind.mjs"
done
replace "$t/mqtt.mjs" 'queueQoSZero: false,' 'queueQoSZero: false,
			timerVariant: "native",'
replace "$t/topic-strategy.mjs" 'import strategy_default from "./strategy.mjs";' 'const strategy_default = (adapter) => adapter;'
replace "$t/topic-strategy.mjs" 'import { noOp } from "./utils.mjs";' 'const noOp = () => {};'
for file in "$t"/*.mjs; do
	pattern='createStrategy|"\./strategy\.mjs"|"\./utils\.mjs"'
	if grep -qE "$pattern" "$file" && [ "$(basename "$file")" != torrent.mjs ]; then
		grep -nE "$pattern" "$file" >&2
		echo "unpatched strategy import in $file" >&2
		exit 1
	fi
done
cat >"$t/shim.mjs" <<'EOF'
/** Trystero's `createStrategy` as the identity, so that an adapter module exports its adapter object. */
export const createStrategy = (adapter) => adapter;
EOF
for kind in torrent nostr mqtt; do
	cat >"$t/$kind.d.mts" <<'EOF'
import type { StrategyAdapter } from "@trystero-p2p/core";

/** The adapter object: scripts/vendor.sh makes `createStrategy` the identity (ADR 0001). */
export declare const joinRoom: StrategyAdapter<object>;
EOF
done

curl -fsS -A "vendor-script" -o "$tmp/qrcodegen.ts" \
	"https://raw.githubusercontent.com/nayuki/QR-Code-generator/$qr_rev/typescript-javascript/qrcodegen.ts"
check "$tmp/qrcodegen.ts" qrcodegen.ts
{
	echo "// @ts-nocheck"
	cat "$tmp/qrcodegen.ts"
} >"$out/qrcodegen.ts"
replace "$out/qrcodegen.ts" '"use strict";' ''
replace "$out/qrcodegen.ts" 'namespace qrcodegen {' 'export namespace qrcodegen {'
replace "$out/qrcodegen.ts" 'namespace qrcodegen.QrCode {' 'export namespace qrcodegen.QrCode {'
replace "$out/qrcodegen.ts" 'namespace qrcodegen.QrSegment {' 'export namespace qrcodegen.QrSegment {'

curl -fsS -A "vendor-script" -o "$tmp/english.txt" \
	"https://raw.githubusercontent.com/bitcoin/bips/$bip_rev/bip-0039/english.txt"
check "$tmp/english.txt" bip39/english.txt
[ "$(grep -cxE '[a-z]{3,8}' "$tmp/english.txt")" -eq 2048 ] || {
	echo "the word list does not have 2048 lower-case words" >&2
	exit 1
}
{
	echo "/** The BIP39 English word list (MIT licence, bitcoin/bips $bip_rev). */"
	echo "export const words: readonly string[] = ["
	sed 's/.*/\t"&",/' "$tmp/english.txt"
	echo "];"
} >"$out/bip39.ts"
echo "vendored files written to $out" >&2
