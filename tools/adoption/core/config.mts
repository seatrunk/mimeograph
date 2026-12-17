import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

const configFile = "mimeograph.json";

interface ConfigDefaults {
  readonly sourceRoot: string;
  readonly packs: readonly string[];
}

interface ConfigOptions {
  readonly root: string;
  readonly availablePacks: readonly string[];
  readonly defaults: ConfigDefaults;
}

interface RepositoryConfig {
  readonly sourceRoot: string;
  readonly packs: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function configError(message: string, cause?: unknown): Error {
  if (cause === undefined) {
    return new Error(`${configFile}: ${message}`);
  }
  return new Error(`${configFile}: ${message}`, { cause });
}

function validateVersion(data: Record<string, unknown>): void {
  if (!("version" in data)) {
    throw configError('"version" is required');
  }
  if (data.version !== 1) {
    throw configError('unsupported "version", expected 1');
  }
}

function validateSourceRoot(
  root: string,
  data: Record<string, unknown>,
): string {
  if (!("sourceRoot" in data)) {
    throw configError('"sourceRoot" is required');
  }
  const value = data.sourceRoot;
  if (typeof value !== "string" || value === "") {
    throw configError(
      '"sourceRoot" must be a single relative POSIX directory',
    );
  }
  if (
    value.startsWith("/") ||
    value.endsWith("/") ||
    value.includes("\\") ||
    value.includes("\0")
  ) {
    throw configError(
      `"sourceRoot" "${value}" must be relative POSIX without leading or trailing slash`,
    );
  }
  const parts = value.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw configError(
      `"sourceRoot" "${value}" must not contain empty, "." or ".." segments`,
    );
  }
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    const info = lstatSync(current, { throwIfNoEntry: false });
    if (info === undefined) {
      throw configError(`"sourceRoot" directory "${value}" does not exist`);
    }
    if (info.isSymbolicLink()) {
      throw configError(
        `"sourceRoot" "${value}" must not be a symbolic link`,
      );
    }
    if (!info.isDirectory()) {
      throw configError(`"sourceRoot" "${value}" must be a directory`);
    }
  }
  return value;
}

function validatePacks(
  data: Record<string, unknown>,
  availablePacks: readonly string[],
): string[] {
  if (!("packs" in data)) {
    throw configError('"packs" is required');
  }
  const value = data.packs;
  if (!Array.isArray(value) || value.length === 0) {
    throw configError('"packs" must be a non-empty list of pack ids');
  }
  const available = new Set(availablePacks);
  const seen = new Set<string>();
  const packs: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry === "") {
      throw configError('"packs" must contain only non-empty pack ids');
    }
    if (!available.has(entry)) {
      throw configError(`"packs" contains unknown pack id "${entry}"`);
    }
    if (seen.has(entry)) {
      throw configError(`"packs" repeats pack id "${entry}"`);
    }
    seen.add(entry);
    packs.push(entry);
  }
  return packs;
}

export function readConfig(options: ConfigOptions): RepositoryConfig {
  const path = join(options.root, configFile);
  if (!existsSync(path)) {
    return {
      sourceRoot: options.defaults.sourceRoot,
      packs: [...options.defaults.packs],
    };
  }
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw configError("could not be read", error);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw configError("is not valid JSON", error);
  }
  if (!isRecord(data)) {
    throw configError("must be a JSON object");
  }
  const allowed = new Set(["version", "sourceRoot", "packs"]);
  for (const key of Object.keys(data)) {
    if (!allowed.has(key)) {
      throw configError(`unknown key "${key}"`);
    }
  }
  validateVersion(data);
  const sourceRoot = validateSourceRoot(options.root, data);
  const packs = validatePacks(data, options.availablePacks);
  return { sourceRoot, packs };
}
