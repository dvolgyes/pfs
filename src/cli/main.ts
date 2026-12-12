#!/usr/bin/env node
import { misused } from "./options.ts";
import { receive } from "./receive.ts";
import { send } from "./send.ts";

const usage = `Usage:
  peer-file-send send FILE [--bits 64|96|128 | --words N] [--message TEXT] [--digest]
  peer-file-send receive CODE|LINK|"WORDS" [-o DIR] [--yes --max-bytes N]

Both commands also take:
  --backend webrtc-node|werift   the WebRTC library (default webrtc-node)
  --relay KIND=URL               a signaling relay, KIND tracker, nostr or mqtt; repeat it; replaces the defaults
  --stun URLS|none               the STUN servers
`;

const commands = { send, receive } as const;

const [name, ...args] = process.argv.slice(2);
const command = Object.hasOwn(commands, name ?? "")
	? commands[name as keyof typeof commands]
	: undefined;
const result =
	command === undefined
		? { misuse: name === undefined ? "" : `Unknown command: ${name}` }
		: await command(args);
if (misused(result)) {
	if (result.misuse !== "") process.stderr.write(`${result.misuse}\n\n`);
	process.stderr.write(usage);
	process.exitCode = 2;
} else process.exitCode = result;
