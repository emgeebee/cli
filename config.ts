import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

export type CliConfig = Record<string, unknown>;

export type PhoneCliConfig = {
  /** UK postcode district for geo lookups (e.g. weather sunrise/sunset). */
  defaultLocation?: string;
  /** Legacy local cache directory used only for one-time migration (see docs/remote-cache.md). */
  cacheDir?: string;
  octo?: CliConfig;
  /** EDF Kraken credentials for electricity (Economy 7). Gas stays under `octo`. */
  edf?: CliConfig;
  cric?: CliConfig;
  ball?: CliConfig;
  bday?: CliConfig;
  money?: CliConfig;
  w?: CliConfig;
  cal?: CliConfig;
  solar?: CliConfig;
  [section: string]: CliConfig | string | undefined;
};

const CONFIG_FILE = ".phone_cli.json";

/** In-process view after a shared-config sync. Null until the first adopt/write. */
let memoryConfig: PhoneCliConfig | null = null;

export function getConfigPath(): string {
  return join(homedir(), CONFIG_FILE);
}

function parseConfigFile(path: string): PhoneCliConfig {
  try {
    const raw = readFileSync(path, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Top-level JSON must be an object.");
    }
    return parsed as PhoneCliConfig;
  } catch (error: unknown) {
    if (
      typeof error === "object" &&
      error != null &&
      "code" in error &&
      (error as { code?: unknown }).code === "ENOENT"
    ) {
      return {};
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to read config at ${path}: ${message}`);
  }
}

/** Always read `~/.phone_cli.json`, ignoring the in-process synced copy. */
export function readLocalPhoneCliConfig(): PhoneCliConfig {
  return parseConfigFile(getConfigPath());
}

export function readPhoneCliConfig(): PhoneCliConfig {
  return memoryConfig ?? readLocalPhoneCliConfig();
}

export function adoptPhoneCliConfig(config: PhoneCliConfig): void {
  memoryConfig = config;
}

export function writePhoneCliConfig(
  config: PhoneCliConfig,
  options?: { pushShared?: boolean },
): void {
  memoryConfig = config;
  const path = getConfigPath();
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  if (options?.pushShared === false) return;
  void import("./lib/sharedConfig")
    .then((mod) => {
      mod.scheduleSharedConfigPush();
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Config sync failed: ${message}`);
    });
}

