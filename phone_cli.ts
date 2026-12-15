#!/usr/bin/env node

import "./lib/cliWrapper";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { childWrapperEnv } from "./lib/cliWrapper";
import { pickUnknownCommand } from "./lib/commandPicker";

const COMMANDS = new Set([
  "i",
  "ball",
  "cal",
  "w",
  "cric",
  "octo",
  "bday",
  "money",
  "cmd",
  "fuel",
  "r",
  "temp",
  "solar",
  "power",
  "status",
]);

/** Commands that share a bundled entrypoint. */
const COMMAND_ENTRYPOINTS: Record<string, string> = {
  octo: "solar",
  power: "solar",
};

function printUsage(): void {
  console.log("phone_cli commands:");
  console.log("  ball   Football fixtures / PL table");
  console.log("  cal    Calendar");
  console.log("  w      Weather");
  console.log("  cric   Cricket fixtures");
  console.log("  power  Solar + energy (tariffs, daily/monthly/yearly)");
  console.log("  octo   Alias for power");
  console.log("  solar  Alias for power");
  console.log("  bday   Birthday age table");
  console.log("  money  Monthly countdown value");
  console.log("  cmd    Home automation shortcuts");
  console.log("         slon, slof, smon, smof, shon, shof, blon, blof, wfh");
  console.log("  fuel   UK fuel prices (near, station, list)");
  console.log("  r      UK rail boards (departures, arrivals, search)");
  console.log("  temp   House temperature history (last 24h)");
  console.log("  status Clock, date, sunrise/sunset");
  console.log("");
  console.log("Run the interactive picker (type to search):");
  console.log("  npx @emgeebee/phone_cli");
  console.log("  npx @emgeebee/phone_cli i");
  console.log("  i");
  console.log("");
  console.log("Usage:");
  console.log("  npx @emgeebee/phone_cli <command> [args]");
  console.log("");
  console.log("Examples:");
  console.log("  npx @emgeebee/phone_cli ball");
  console.log("  npx @emgeebee/phone_cli ball pl");
  console.log("  npx @emgeebee/phone_cli money");
  console.log("  npx @emgeebee/phone_cli cmd");
  console.log("  npx @emgeebee/phone_cli cmd slon");
  console.log('  npx @emgeebee/phone_cli fuel near "SE1 9SG" --fuel E10');
  console.log('  npx @emgeebee/phone_cli r departures KGX');
  console.log("  npx @emgeebee/phone_cli temp");
  console.log("  npx @emgeebee/phone_cli power");
}

function runSubcommand(command: string, args: string[]): never {
  const entry = COMMAND_ENTRYPOINTS[command] ?? command;
  const scriptPath = join(__dirname, `${entry}.js`);
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    stdio: "inherit",
    env: childWrapperEnv(),
  });
  process.exit(result.status ?? 1);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let cmd = args[0];

  if (!cmd) {
    if (process.stdin.isTTY && process.stdout.isTTY) {
      runSubcommand("i", []);
    }
    printUsage();
    return;
  }

  if (cmd === "--help" || cmd === "-h") {
    printUsage();
    return;
  }

  if (!COMMANDS.has(cmd)) {
    const selected = await pickUnknownCommand(cmd, [...COMMANDS], args);
    if (!selected) {
      console.error(`Unknown command: ${cmd}`);
      console.error("");
      printUsage();
      process.exit(1);
    }
    cmd = selected;
  }

  runSubcommand(cmd, args.slice(1));
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

export {};

