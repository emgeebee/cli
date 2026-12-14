#!/usr/bin/env node

import "./lib/cliWrapper";
import { buildCli } from "./rail/buildCli";
import { correctSubcommand } from "./lib/commandPicker";
import { ensureSharedConfigLoaded } from "./lib/sharedConfig";
import { formatAppError, toAppError } from "./rail/lib/errors";

const railArgs = process.argv.slice(2);
void (railArgs.includes("--help") || railArgs.includes("-h")
  ? Promise.resolve()
  : ensureSharedConfigLoaded()
)
  .then(async () => {
    const args = await correctSubcommand(railArgs, ["departures", "arrivals", "search"], ["--no-color"]);
    return buildCli().parseAsync([
      process.argv[0] ?? "node",
      process.argv[1] ?? "r",
      ...args,
    ]);
  })
  .catch((error: unknown) => {
    const message = formatAppError(toAppError(error));
    process.stderr.write(`${message}\n`);
    process.exit(1);
  });

export {};
