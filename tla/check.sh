#!/usr/bin/env bash
# Runs TLC on every configuration; ReceiverCloses.cfg and BadResume.cfg must fail, the others must pass.
set -euo pipefail
cd "$(dirname "$0")"
jar=${TLA2TOOLS:-$HOME/.local/share/tlaplus/tla2tools.jar}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp TransferClose.tla "$work"/
status=0
for cfg in Happy NetworkFaults Faults Resume ReceiverCloses BadResume; do
	if java -XX:+UseParallelGC -cp "$jar" tlc2.TLC -workers auto -deadlock \
		-metadir "$work/meta-$cfg" -config "$PWD/$cfg.cfg" "$work/TransferClose.tla" >"$work/$cfg.log" 2>&1; then
		passed=yes
	elif grep -qE "(Invariant|Temporal properties|Action property) .*(is|were) violated" "$work/$cfg.log"; then
		passed=no
	else
		passed=error
	fi
	expected=yes
	[[ $cfg == ReceiverCloses || $cfg == BadResume ]] && expected=no
	if [[ $passed == "$expected" ]]; then
		echo "ok   $cfg (passed=$passed)" >&2
	else
		echo "FAIL $cfg (passed=$passed, expected=$expected)" >&2
		cat "$work/$cfg.log" >&2
		status=1
	fi
done
exit "$status"
