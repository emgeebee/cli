import { writeSync } from "node:fs";
import { readPackageVersion } from "./version";

const CHILD_MARKER = "PHONE_CLI_WRAPPED";
let managedSignals = false;

export function childWrapperEnv(): NodeJS.ProcessEnv {
  return { ...process.env, [CHILD_MARKER]: "1" };
}

export function useManagedSignals(): void {
  managedSignals = true;
}

if (process.env[CHILD_MARKER] !== "1") {
  const version = readPackageVersion();
  let finished = false;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    writeSync(2, `phone_cli v${version} | ${new Date().toISOString()}\n`);
  };
  process.on("exit", finish);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    const handleSignal = (): void => {
      if (managedSignals) return;
      finish();
      process.removeListener(signal, handleSignal);
      process.kill(process.pid, signal);
    };
    process.on(signal, handleSignal);
  }
  writeSync(2, `phone_cli v${version}\n`);
}
