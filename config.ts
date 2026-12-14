import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import {
  createScanner,
  parseTree,
  printParseErrorCode,
  stripComments,
  SyntaxKind,
  type ParseError,
} from "jsonc-parser";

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
    const errors: ParseError[] = [];
    parseTree(raw, errors, { allowTrailingComma: true });
    if (errors.length > 0) {
      const error = errors[0]!;
      const precedingLines = raw.slice(0, error.offset).split(/\r\n|\r|\n/);
      const line = precedingLines.length;
      const column = precedingLines[line - 1]!.length + 1;
      throw new Error(`Invalid JSON: ${printParseErrorCode(error.error)} at line ${line}, column ${column}.`);
    }
    // Let JSON.parse construct objects so keys such as "__proto__" remain ordinary properties.
    const json = stripComments(raw, " ").split("");
    const scanner = createScanner(json.join(""), true);
    let previous = SyntaxKind.Unknown;
    let previousOffset = 0;
    for (let token = scanner.scan(); token !== SyntaxKind.EOF; token = scanner.scan()) {
      if (previous === SyntaxKind.CommaToken && (token === SyntaxKind.CloseBraceToken || token === SyntaxKind.CloseBracketToken)) {
        json[previousOffset] = " ";
      }
      previous = token;
      previousOffset = scanner.getTokenOffset();
    }
    const parsed: unknown = JSON.parse(json.join(""));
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

