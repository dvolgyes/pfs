#!/usr/bin/env bash
# Runs TLC on every configuration; the configurations in `fails` must fail, the others must pass.
set -euo pipefail
cd "$(dirname "$0")"
jar=${TLA2TOOLS:-$HOME/.local/share/tlaplus/tla2tools.jar}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp TransferClose.tla OneShot.tla "$work"/
fails=" ReceiverCloses BadResume OneShotReach OneShotRejoin OneShotKeep "
status=0
for cfg in Happy NetworkFaults Faults Resume ReceiverCloses BadResume OneShot OneShotReach OneShotRejoin OneShotKeep; do
	module=TransferClose
	[[ $cfg == OneShot* ]] && module=OneShot
	if java -XX:+UseParallelGC -cp "$jar" tlc2.TLC -workers auto -deadlock \
		-metadir "$work/meta-$cfg" -config "$PWD/$cfg.cfg" "$work/$module.tla" >"$work/$cfg.log" 2>&1; then
		passed=yes
	elif grep -qE "(Invariant|Temporal properties|Action property) .*(is|were) violated" "$work/$cfg.log"; then
		passed=no
	else
		passed=error
	fi
	expected=yes
	[[ $fails == *" $cfg "* ]] && expected=no
	if [[ $passed == "$expected" ]]; then
		echo "ok   $cfg (passed=$passed)" >&2
	else
		echo "FAIL $cfg (passed=$passed, expected=$expected)" >&2
		cat "$work/$cfg.log" >&2
		status=1
	fi
done
exit "$status"
