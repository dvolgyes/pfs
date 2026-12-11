#!/usr/bin/env node
const usage = `Usage:
  peer-file-send send PATH... [--room ID] [--from NAME] [--digest]
  peer-file-send receive ID [-o DIR] [--yes --max-bytes N]

The commands are not implemented yet.
`;

process.stderr.write(usage);
process.exitCode = 2;
