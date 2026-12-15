#!/usr/bin/env node

import "./lib/cliWrapper";
import { input } from "@inquirer/prompts";

import { LAUNCHER_COMMANDS, runLauncherCommand } from "./lib/commands";

const COMMANDS = [
  ...LAUNCHER_COMMANDS,
  { value: 15, cmd: "status", name: "status", description: "Clock, date, sunrise/sunset" },
];

function usage(): void {
  console.log("Usage:");
  console.log("  i");
  console.log("");
  console.log("Interactive picker for phone_cli scripts.");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === "--help" || args[0] === "-h") {
    usage();
    return;
  }
  if (args.length > 0) {
    throw new Error("i does not take arguments. Run a script directly, e.g. ball or solar.");
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Interactive picker requires a TTY.");
  }

  const label = (cmd: typeof COMMANDS[number]): string =>
    [cmd.cmd, cmd.extraArgs].filter(Boolean).join(" ");
  const suggest = (value: string): typeof COMMANDS[number] | undefined => {
    const query = value.trim().toLowerCase();
    if (!query) return undefined;
    return COMMANDS.find((cmd) => label(cmd).toLowerCase() === query)
      ?? COMMANDS.find((cmd) => label(cmd).toLowerCase().startsWith(query))
      ?? COMMANDS.find((cmd) => `${cmd.name} ${cmd.description}`.toLowerCase().includes(query));
  };
  const command = await input({
    message: "Run which script? (type to search, enter to accept)",
    transformer: (value, { isFinal }) => {
      const suggestion = suggest(value);
      return !isFinal && suggestion
        ? `${value} \x1b[2m→ ${label(suggestion)} — ${suggestion.description}\x1b[0m`
        : value;
    },
    validate: (value) => suggest(value) ? true : "Type a matching command or description.",
  });

  const selectedCommand = suggest(command);
  if (!selectedCommand) {
    throw new Error("Unknown command selection.");
  }

  const extraArgsRaw = selectedCommand.extraArgs ? selectedCommand.extraArgs : await input({
    message: "Extra arguments (optional)",
    default: "",
  });

  const extraArgs = extraArgsRaw.trim().length > 0 ? extraArgsRaw.trim().split(/\s+/) : [];

  process.exit(runLauncherCommand({
    ...selectedCommand,
    extraArgs: extraArgs.length > 0 ? extraArgs.join(" ") : selectedCommand.extraArgs,
  }));
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(message);
  console.error("");
  usage();
  process.exit(1);
});

export {};
