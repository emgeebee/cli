import { select } from "@inquirer/prompts";

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 0; i < a.length; i++) {
    const current = [i + 1];
    for (let j = 0; j < b.length; j++) {
      current.push(Math.min(
        current[j]! + 1,
        previous[j + 1]! + 1,
        previous[j]! + (a[i] === b[j] ? 0 : 1),
      ));
    }
    previous = current;
  }
  return previous[b.length]!;
}

export async function pickUnknownCommand(
  unknown: string,
  commands: readonly string[],
  args: readonly string[],
): Promise<string | undefined> {
  if (!process.stdin.isTTY || !process.stderr.isTTY || args.includes("--json")) {
    return undefined;
  }

  const ranked = [...commands].sort(
    (a, b) => editDistance(unknown.toLowerCase(), a) - editDistance(unknown.toLowerCase(), b),
  );
  return select<string | undefined>({
    message: `Unknown command "${unknown}". Did you mean...`,
    choices: [
      ...ranked.map((command) => ({ name: command, value: command })),
      { name: "Cancel", value: undefined },
    ],
  });
}

export async function correctSubcommand(
  args: string[],
  commands: readonly string[],
  globalFlags: readonly string[],
): Promise<string[]> {
  let index = 0;
  while (index < args.length && globalFlags.includes(args[index]!)) index++;
  const command = args[index];
  if (!command || command.startsWith("-") || command === "help" || commands.includes(command)) {
    return args;
  }
  const selected = await pickUnknownCommand(command, commands, args);
  if (!selected) return args;
  const corrected = [...args];
  corrected[index] = selected;
  return corrected;
}
