import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const DEFAULT_LOCAL_API_URL = "http://127.0.0.1:3009";

export interface RemoteProfile {
  apiBaseUrl: string;
  /** Frontend origin for browser login; defaults to a best-effort derivation from apiBaseUrl. */
  webBaseUrl?: string;
  token?: string;
  refreshToken?: string;
}

export interface CliConfig extends RemoteProfile {
  currentRemote?: string;
  remotes?: Record<string, RemoteProfile>;
}

const configPath = join(homedir(), ".blogus-cli", "config.json");

let runtimeRemoteOverride: string | undefined;

export function setRuntimeRemoteOverride(target?: string) {
  runtimeRemoteOverride = target?.trim() || undefined;
}

export function cleanBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

function stripUndefinedProfile(profile: RemoteProfile): RemoteProfile {
  const out: RemoteProfile = { apiBaseUrl: cleanBaseUrl(profile.apiBaseUrl) };
  if (profile.webBaseUrl) out.webBaseUrl = cleanBaseUrl(profile.webBaseUrl);
  if (profile.token) out.token = profile.token;
  if (profile.refreshToken) out.refreshToken = profile.refreshToken;
  return out;
}

export function inferRemoteName(apiBaseUrl: string, existingRemotes: Record<string, RemoteProfile> = {}): string {
  const cleaned = cleanBaseUrl(apiBaseUrl);
  for (const [name, p] of Object.entries(existingRemotes)) {
    if (cleanBaseUrl(p.apiBaseUrl) === cleaned) {
      return name;
    }
  }

  try {
    const parsed = new URL(cleaned);
    if (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "0.0.0.0") {
      return "local";
    }
    if (!existingRemotes.prod) {
      return "prod";
    }
    return parsed.hostname.replace(/[^a-zA-Z0-9_-]/g, "-") || "remote";
  } catch {
    return "remote";
  }
}

/** 归一化存储结构：保持顶层字段与 remotes[currentRemote] 同步，并内置 local 预设 */
export function normalizeStoredConfig(raw?: Partial<CliConfig> | null): CliConfig & {
  currentRemote: string;
  remotes: Record<string, RemoteProfile>;
} {
  const remotes: Record<string, RemoteProfile> = {};
  if (raw?.remotes) {
    for (const [k, v] of Object.entries(raw.remotes)) {
      if (v?.apiBaseUrl) {
        remotes[k] = stripUndefinedProfile(v);
      }
    }
  }

  const topUrl = cleanBaseUrl(raw?.apiBaseUrl || DEFAULT_LOCAL_API_URL);
  const currentRemote = raw?.currentRemote || inferRemoteName(topUrl, remotes);

  // 顶层字段为当前激活环境的权威镜像
  remotes[currentRemote] = stripUndefinedProfile({
    apiBaseUrl: topUrl,
    webBaseUrl: raw?.webBaseUrl ?? remotes[currentRemote]?.webBaseUrl,
    token: raw?.token ?? remotes[currentRemote]?.token,
    refreshToken: raw?.refreshToken ?? remotes[currentRemote]?.refreshToken
  });

  if (!remotes.local) {
    remotes.local = { apiBaseUrl: DEFAULT_LOCAL_API_URL };
  }

  const active = remotes[currentRemote];
  return {
    ...active,
    currentRemote,
    remotes
  };
}

async function readRawDiskConfig(): Promise<Partial<CliConfig> | null> {
  try {
    const content = await readFile(configPath, "utf8");
    return JSON.parse(content) as Partial<CliConfig>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

async function saveNormalizedDiskConfig(config: CliConfig & { currentRemote: string; remotes: Record<string, RemoteProfile> }) {
  const active = stripUndefinedProfile(config.remotes[config.currentRemote] ?? { apiBaseUrl: config.apiBaseUrl });
  const payload: CliConfig = {
    ...active,
    currentRemote: config.currentRemote,
    remotes: config.remotes
  };
  await mkdir(dirname(configPath), { recursive: true });
  await writeFile(configPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function getActiveSelector(): string | undefined {
  return (
    runtimeRemoteOverride ||
    process.env.BLOGUS_REMOTE?.trim() ||
    process.env.BLOGUS_API_BASE_URL?.trim() ||
    process.env.BLOGUS_API_URL?.trim() ||
    undefined
  );
}

export function resolveEffectiveConfig(
  diskRaw: Partial<CliConfig> | null,
  selector?: string
): CliConfig & { effectiveRemoteName?: string } {
  const normalized = normalizeStoredConfig(diskRaw);
  if (!selector) {
    return {
      ...normalized,
      effectiveRemoteName: normalized.currentRemote
    };
  }

  const trimmed = selector.trim();
  if (normalized.remotes[trimmed]) {
    const p = normalized.remotes[trimmed];
    return {
      apiBaseUrl: p.apiBaseUrl,
      webBaseUrl: p.webBaseUrl,
      token: p.token,
      refreshToken: p.refreshToken,
      currentRemote: normalized.currentRemote,
      remotes: normalized.remotes,
      effectiveRemoteName: trimmed
    };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    const cleaned = cleanBaseUrl(trimmed);
    const matched = Object.entries(normalized.remotes).find(([, p]) => cleanBaseUrl(p.apiBaseUrl) === cleaned);
    if (matched) {
      const [name, p] = matched;
      return {
        apiBaseUrl: p.apiBaseUrl,
        webBaseUrl: p.webBaseUrl,
        token: p.token,
        refreshToken: p.refreshToken,
        currentRemote: normalized.currentRemote,
        remotes: normalized.remotes,
        effectiveRemoteName: name
      };
    }
    return {
      apiBaseUrl: cleaned,
      currentRemote: normalized.currentRemote,
      remotes: normalized.remotes,
      effectiveRemoteName: inferRemoteName(cleaned, normalized.remotes)
    };
  }

  throw new Error(
    `Unknown remote "${trimmed}". Run "blogus-cli remote ls" to inspect configured remotes, or pass a full http(s):// URL.`
  );
}

export async function readConfig(): Promise<CliConfig> {
  const raw = await readRawDiskConfig();
  return resolveEffectiveConfig(raw, getActiveSelector());
}

export async function writeConfig(next: CliConfig) {
  const raw = await readRawDiskConfig();
  const normalized = normalizeStoredConfig(raw);
  const selector = getActiveSelector();

  if (selector) {
    const resolved = resolveEffectiveConfig(raw, selector);
    const targetName = resolved.effectiveRemoteName ?? inferRemoteName(next.apiBaseUrl, normalized.remotes);
    normalized.remotes[targetName] = stripUndefinedProfile({
      apiBaseUrl: next.apiBaseUrl,
      webBaseUrl: next.webBaseUrl,
      token: next.token,
      refreshToken: next.refreshToken
    });
    await saveNormalizedDiskConfig(normalized);
    return;
  }

  const activeName = normalized.currentRemote;
  normalized.remotes[activeName] = stripUndefinedProfile({
    apiBaseUrl: next.apiBaseUrl,
    webBaseUrl: next.webBaseUrl,
    token: next.token,
    refreshToken: next.refreshToken
  });
  await saveNormalizedDiskConfig(normalized);
}

export async function clearToken() {
  const config = await readConfig();
  delete config.token;
  delete config.refreshToken;
  await writeConfig(config);
}

export async function removeConfig() {
  await rm(configPath, { force: true });
}

export interface RemoteSummaryItem {
  name: string;
  apiBaseUrl: string;
  webBaseUrl?: string;
  active: boolean;
  authenticated: boolean;
}

export async function listRemoteProfiles(): Promise<{
  currentRemote: string;
  overrideSelector?: string;
  remotes: RemoteSummaryItem[];
}> {
  const raw = await readRawDiskConfig();
  const normalized = normalizeStoredConfig(raw);
  const overrideSelector = getActiveSelector();

  const items: RemoteSummaryItem[] = Object.entries(normalized.remotes).map(([name, p]) => ({
    name,
    apiBaseUrl: p.apiBaseUrl,
    webBaseUrl: p.webBaseUrl,
    active: name === normalized.currentRemote,
    authenticated: Boolean(p.token)
  }));

  return {
    currentRemote: normalized.currentRemote,
    overrideSelector,
    remotes: items
  };
}

export async function useRemoteProfile(target: string): Promise<{ name: string; profile: RemoteProfile }> {
  const raw = await readRawDiskConfig();
  const normalized = normalizeStoredConfig(raw);
  const trimmed = target.trim();

  let targetName: string;
  if (normalized.remotes[trimmed]) {
    targetName = trimmed;
  } else if (/^https?:\/\//i.test(trimmed)) {
    const cleaned = cleanBaseUrl(trimmed);
    const existing = Object.entries(normalized.remotes).find(([, p]) => cleanBaseUrl(p.apiBaseUrl) === cleaned);
    if (existing) {
      targetName = existing[0];
    } else {
      targetName = inferRemoteName(cleaned, normalized.remotes);
      normalized.remotes[targetName] = { apiBaseUrl: cleaned };
    }
  } else {
    throw new Error(
      `Remote "${trimmed}" not found. Add it first with: blogus-cli remote set ${trimmed} <http(s)://host>`
    );
  }

  normalized.currentRemote = targetName;
  await saveNormalizedDiskConfig(normalized);
  return { name: targetName, profile: normalized.remotes[targetName] };
}

export async function upsertRemoteProfile(
  name: string,
  apiBaseUrl: string,
  webBaseUrl?: string
): Promise<RemoteProfile> {
  const cleanName = name.trim();
  if (!cleanName || /^https?:\/\//i.test(cleanName)) {
    throw new Error("Provide a short remote alias (e.g. local, prod, staging)");
  }
  if (!/^https?:\/\//i.test(apiBaseUrl.trim())) {
    throw new Error("Remote URL must start with http:// or https://");
  }

  const raw = await readRawDiskConfig();
  const normalized = normalizeStoredConfig(raw);
  const cleanedUrl = cleanBaseUrl(apiBaseUrl);
  const prev = normalized.remotes[cleanName];
  const urlChanged = prev && cleanBaseUrl(prev.apiBaseUrl) !== cleanedUrl;

  normalized.remotes[cleanName] = stripUndefinedProfile({
    apiBaseUrl: cleanedUrl,
    webBaseUrl: webBaseUrl ? cleanBaseUrl(webBaseUrl) : prev?.webBaseUrl,
    token: urlChanged ? undefined : prev?.token,
    refreshToken: urlChanged ? undefined : prev?.refreshToken
  });

  await saveNormalizedDiskConfig(normalized);
  return normalized.remotes[cleanName];
}

export async function removeRemoteProfile(name: string): Promise<void> {
  const raw = await readRawDiskConfig();
  const normalized = normalizeStoredConfig(raw);
  const cleanName = name.trim();
  if (!normalized.remotes[cleanName]) {
    throw new Error(`Remote "${cleanName}" does not exist`);
  }
  if (cleanName === normalized.currentRemote) {
    throw new Error(`Cannot remove active remote "${cleanName}". Switch to another remote first.`);
  }
  delete normalized.remotes[cleanName];
  await saveNormalizedDiskConfig(normalized);
}
