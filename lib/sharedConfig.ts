import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import {
  adoptPhoneCliConfig,
  readLocalPhoneCliConfig,
  readPhoneCliConfig,
  writePhoneCliConfig,
  type PhoneCliConfig,
} from "../config";
import { getDocument, saveDocument } from "./docsApi";

/** Remote docs id for config shared across devices. */
export const SHARED_CONFIG_DOC_ID = "phone-cli-config";

const SHARED_CONFIG_TITLE = "phone-cli config";
const PUSH_DEBOUNCE_MS = 500;

/**
 * Stay on each device. `cal.token` authenticates the docs API, so it cannot
 * live in the document it unlocks. `cacheDir` is a machine path.
 */
const LOCAL_ONLY_TOP_LEVEL = new Set(["cacheDir"]);

type SharedConfigDocument = {
  updatedAt: string;
  config: PhoneCliConfig;
};

type SyncState = {
  updatedAt: string;
  hash: string;
};

let loaded = false;
let inflight: Promise<void> | null = null;
let pushDirty = false;
let pushGeneration = 0;
let pushTimer: ReturnType<typeof setTimeout> | undefined;
let flushing: Promise<void> | null = null;

function syncStatePath(): string {
  return join(homedir(), ".phone_cli.sync.json");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asConfig(value: unknown): PhoneCliConfig {
  return isRecord(value) ? (value as PhoneCliConfig) : {};
}

function readCalToken(config: PhoneCliConfig): string | null {
  const token = isRecord(config.cal) ? config.cal.token : undefined;
  if (typeof token !== "string" || !token.trim()) return null;
  return token.trim();
}

/** Config fields safe to store in the shared docs document. */
export function sharedConfigSlice(config: PhoneCliConfig): PhoneCliConfig {
  const shared: PhoneCliConfig = {};
  for (const [key, value] of Object.entries(config)) {
    if (LOCAL_ONLY_TOP_LEVEL.has(key)) continue;
    if (key === "cal" && isRecord(value)) {
      const cal = { ...value };
      delete cal.token;
      if (Object.keys(cal).length > 0) shared.cal = cal;
      continue;
    }
    shared[key] = value as PhoneCliConfig[string];
  }
  return shared;
}

function mergeLocalOnly(remoteShared: PhoneCliConfig, local: PhoneCliConfig): PhoneCliConfig {
  const merged: PhoneCliConfig = { ...sharedConfigSlice(remoteShared) };
  if (typeof local.cacheDir === "string" && local.cacheDir.trim()) {
    merged.cacheDir = local.cacheDir;
  }
  const token = readCalToken(local);
  const cal = isRecord(merged.cal) ? { ...merged.cal } : {};
  delete cal.token;
  if (token) cal.token = token;
  if (Object.keys(cal).length > 0) merged.cal = cal;
  else delete merged.cal;
  return merged;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(",")}]`;
  }
  if (isRecord(value)) {
    const entries = Object.entries(value).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function hashConfig(config: PhoneCliConfig): string {
  return createHash("sha256").update(stableStringify(sharedConfigSlice(config))).digest("hex");
}

function readSyncState(): SyncState | null {
  try {
    const parsed = JSON.parse(readFileSync(syncStatePath(), "utf8")) as unknown;
    if (!isRecord(parsed)) return null;
    const updatedAt = parsed.updatedAt;
    const hash = parsed.hash;
    if (typeof updatedAt !== "string" || typeof hash !== "string") return null;
    return { updatedAt, hash };
  } catch {
    return null;
  }
}

function writeSyncState(state: SyncState): void {
  writeFileSync(syncStatePath(), `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

function isSharedDocument(value: unknown): value is SharedConfigDocument {
  if (!isRecord(value)) return false;
  return typeof value.updatedAt === "string" && isRecord(value.config);
}

function currentConfig(): PhoneCliConfig {
  return readPhoneCliConfig();
}

async function pushSnapshot(config: PhoneCliConfig, token: string, generation: number): Promise<void> {
  const shared = sharedConfigSlice(config);
  const updatedAt = new Date().toISOString();
  await saveDocument(
    SHARED_CONFIG_DOC_ID,
    SHARED_CONFIG_TITLE,
    { updatedAt, config: shared },
    token,
  );
  writeSyncState({ updatedAt, hash: hashConfig(shared) });
  if (pushGeneration === generation) pushDirty = false;
}

async function pushCurrentConfig(config: PhoneCliConfig, token: string): Promise<void> {
  if (flushing) await flushing;
  const generation = pushGeneration;
  const run = pushSnapshot(config, token, generation).finally(() => {
    if (flushing === run) flushing = null;
  });
  flushing = run;
  await run;
}

function applyRemote(remote: SharedConfigDocument, local: PhoneCliConfig): void {
  const merged = mergeLocalOnly(asConfig(remote.config), local);
  writePhoneCliConfig(merged, { pushShared: false });
  writeSyncState({ updatedAt: remote.updatedAt, hash: hashConfig(merged) });
}

async function reconcile(): Promise<void> {
  if (pushDirty) {
    await flushSharedConfig();
    if (pushDirty) return;
  }

  const localFile = readLocalPhoneCliConfig();
  const current = currentConfig();
  const token = readCalToken(current) ?? readCalToken(localFile);
  if (!token) {
    adoptPhoneCliConfig(current);
    return;
  }

  const remoteRaw = await getDocument<unknown>(SHARED_CONFIG_DOC_ID, token);
  const localForMerge = readCalToken(current) ? current : localFile;

  if (!isSharedDocument(remoteRaw)) {
    await pushCurrentConfig(localForMerge, token);
    adoptPhoneCliConfig(localForMerge);
    return;
  }

  const remoteShared = sharedConfigSlice(asConfig(remoteRaw.config));
  const localShared = sharedConfigSlice(localForMerge);
  if (hashConfig(localShared) === hashConfig(remoteShared)) {
    writeSyncState({ updatedAt: remoteRaw.updatedAt, hash: hashConfig(remoteShared) });
    adoptPhoneCliConfig(localForMerge);
    return;
  }

  const sync = readSyncState();
  const localHash = hashConfig(localShared);
  const remoteHash = hashConfig(remoteShared);
  const localMatchesSync = sync?.hash === localHash;
  const remoteMatchesSync = sync?.hash === remoteHash;

  if (!sync) {
    if (Object.keys(remoteShared).length > 0) {
      applyRemote(remoteRaw, localFile);
      return;
    }
    await pushCurrentConfig(localForMerge, token);
    adoptPhoneCliConfig(localForMerge);
    return;
  }

  if (localMatchesSync && !remoteMatchesSync) {
    applyRemote(remoteRaw, localFile);
    return;
  }
  if (!localMatchesSync && remoteMatchesSync) {
    await pushCurrentConfig(localForMerge, token);
    adoptPhoneCliConfig(localForMerge);
    return;
  }

  console.error("Config sync: local and shared config both changed; keeping the shared copy.");
  applyRemote(remoteRaw, localFile);
}

async function doReconcile(): Promise<void> {
  try {
    await reconcile();
    loaded = true;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Config sync failed: ${message}`);
  }
}

/** Pull or publish shared config. Later calls in the same process are free unless `refresh` is set. */
export async function ensureSharedConfigLoaded(options?: { refresh?: boolean }): Promise<void> {
  if (loaded && !options?.refresh) return;
  if (inflight) {
    await inflight;
    if (loaded && !options?.refresh) return;
  }
  const run = doReconcile();
  inflight = run.finally(() => {
    if (inflight === run) inflight = null;
  });
  await inflight;
}

export function scheduleSharedConfigPush(): void {
  pushDirty = true;
  pushGeneration += 1;
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = undefined;
    void flushSharedConfig().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Config sync failed: ${message}`);
    });
  }, PUSH_DEBOUNCE_MS);
}

/** Write the in-process config to the shared docs document immediately. */
export async function flushSharedConfig(): Promise<void> {
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = undefined;
  }
  if (flushing) {
    await flushing;
    if (pushDirty) return flushSharedConfig();
    return;
  }
  if (!pushDirty) return;

  const generation = pushGeneration;
  const config = readPhoneCliConfig();
  const token = readCalToken(config) ?? readCalToken(readLocalPhoneCliConfig());
  if (!token) return;

  const run = pushSnapshot(config, token, generation).finally(() => {
    if (flushing === run) flushing = null;
  });
  flushing = run;
  try {
    await run;
  } catch (error) {
    pushDirty = true;
    pushGeneration += 1;
    throw error;
  }
  if (pushDirty) return flushSharedConfig();
}
