import { spawnSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { add, type Counts } from "../../core/baseline.mts";
import type { PackContext, ScanResult } from "../../core/pack.mts";
import { withRuleConfig } from "./rules.mts";

const walkArgs = [
  "--no-ignore",
  "hidden",
  "--no-ignore",
  "dot",
  "--no-ignore",
  "vcs",
  "--no-ignore",
  "exclude",
  "--no-ignore",
  "global",
  "--no-ignore",
  "parent",
  "--globs",
  "!node_modules",
  "--globs",
  "!node_modules/**",
  "--globs",
  "!**/node_modules",
  "--globs",
  "!**/node_modules/**",
  "--globs",
  "!.git",
  "--globs",
  "!.git/**",
  "--globs",
  "!**/.git",
  "--globs",
  "!**/.git/**",
];

const batchSize = 200;
const commentKinds = "line_comment, block_comment, attribute";
const docIdentifierPattern = /^(?:r#)?doc$/;

const noCommentsMessage =
  "Rust files must not contain any comment or doc attribute. Remove every line and block comment (including doc comments, `ast-grep-ignore`, `///`, `//!`, `/** ... */`, `/*! ... */`) and any `#[doc = ...]` / `#![doc = ...]` attribute, including raw `r#doc` and attributes inside `cfg_attr`; documentation belongs outside the source file.";

const noUnsafeMessage =
  'Do not use `unsafe`: no `unsafe` blocks, functions, traits, impls or function pointer types, no `#[unsafe(...)]` attributes, no `extern` blocks (`foreign_mod_item`) and no `transmute` or `transmute_copy`. Keep code safe; declare FFI functions as safe `pub extern "C" fn` without `#[unsafe(...)]` and use safe function pointer types such as `extern "C" fn()`.';

interface ParsedRange {
  readonly line: number;
  readonly startByte: number;
  readonly endByte: number;
}

interface ParsedEntry {
  readonly file: string;
  readonly text: string;
  readonly range: ParsedRange;
  readonly ruleId: string | null;
  readonly severity: string | null;
  readonly message: string | null;
}

interface MatchRecord {
  readonly file: string;
  readonly ruleId: string;
  readonly startByte: number;
  readonly endByte: number;
  readonly line: number;
  readonly message: string;
}

interface Accumulator {
  readonly counts: Counts;
  readonly seen: Set<string>;
  readonly records: MatchRecord[];
  readonly unsafeRanges: Map<string, ParsedRange[]>;
}

interface LexedIdentifier {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizePath(path: string): string {
  return path.replace(/^\.\//, "");
}

function parseRange(value: unknown, line: string): ParsedRange {
  if (!isRecord(value)) {
    throw new Error(`unexpected ast-grep output: ${line.slice(0, 200)}`);
  }
  const start = value.start;
  const byteOffset = value.byteOffset;
  if (
    !isRecord(start) ||
    typeof start.line !== "number" ||
    !isRecord(byteOffset) ||
    typeof byteOffset.start !== "number" ||
    typeof byteOffset.end !== "number"
  ) {
    throw new Error(`unexpected ast-grep output: ${line.slice(0, 200)}`);
  }
  return {
    line: start.line,
    startByte: byteOffset.start,
    endByte: byteOffset.end,
  };
}

function parseEntry(value: unknown, line: string): ParsedEntry {
  if (
    !isRecord(value) ||
    typeof value.file !== "string" ||
    typeof value.text !== "string"
  ) {
    throw new Error(`unexpected ast-grep output: ${line.slice(0, 200)}`);
  }
  return {
    file: normalizePath(value.file),
    text: value.text,
    range: parseRange(value.range, line),
    ruleId: typeof value.ruleId === "string" ? value.ruleId : null,
    severity: typeof value.severity === "string" ? value.severity : null,
    message: typeof value.message === "string" ? value.message : null,
  };
}

function parseStream(
  output: string,
  onEntry: (entry: ParsedEntry) => void,
): void {
  for (const line of output.split("\n")) {
    if (line.trim() === "") {
      continue;
    }
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch (error) {
      throw new Error(`unexpected ast-grep output: ${line.slice(0, 200)}`, {
        cause: error,
      });
    }
    onEntry(parseEntry(value, line));
  }
}

function isRustUsableFile(root: string, path: string): boolean {
  const info = lstatSync(join(root, path), { throwIfNoEntry: false });
  return info !== undefined && info.isFile() && !info.isSymbolicLink();
}

function collectRustFiles(ctx: PackContext): string[] {
  const wanted = (path: string): boolean => {
    if (!path.endsWith(".rs")) {
      return false;
    }
    if (path === "target" || path.startsWith("target/")) {
      return false;
    }
    return !path.split("/").includes("node_modules");
  };
  if (ctx.files !== null) {
    const files = new Set<string>();
    for (const file of ctx.files) {
      if (wanted(file) && isRustUsableFile(ctx.root, file)) {
        files.add(file);
      }
    }
    return [...files].sort();
  }
  const found: string[] = [];
  const visit = (relativeDir: string, depth: number): void => {
    const absolute =
      relativeDir === "" ? ctx.root : join(ctx.root, relativeDir);
    for (const entry of readdirSync(absolute, { withFileTypes: true })) {
      const relative =
        relativeDir === "" ? entry.name : `${relativeDir}/${entry.name}`;
      const info = lstatSync(join(ctx.root, relative), {
        throwIfNoEntry: false,
      });
      if (info === undefined || info.isSymbolicLink()) {
        continue;
      }
      if (info.isDirectory()) {
        if (entry.name === ".git" || entry.name === "node_modules") {
          continue;
        }
        if (depth === 0 && entry.name === "target") {
          continue;
        }
        visit(relative, depth + 1);
        continue;
      }
      if (info.isFile() && wanted(relative)) {
        found.push(relative);
      }
    }
  };
  visit("", 0);
  return found.sort();
}

function batch<T>(items: T[]): T[][] {
  const groups: T[][] = [];
  for (let index = 0; index < items.length; index += batchSize) {
    groups.push(items.slice(index, index + batchSize));
  }
  return groups;
}

function fileArgs(files: readonly string[]): string[] {
  return files.map((file) => `./${file}`);
}

function scanBatch(
  cwd: string,
  config: string,
  files: readonly string[],
): ParsedEntry[] {
  const args = [
    "scan",
    "--json=stream",
    "--config",
    config,
    ...walkArgs,
    ...fileArgs(files),
  ];
  const result = spawnSync("ast-grep", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 1024 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error("could not run ast-grep", { cause: result.error });
  }
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`ast-grep scan failed: ${result.stderr.trim()}`);
  }
  const entries: ParsedEntry[] = [];
  parseStream(result.stdout, (entry) => {
    entries.push(entry);
  });
  if (result.status === 1 && entries.length === 0) {
    throw new Error(
      `ast-grep reported errors but no violations: ${result.stderr.trim()}`,
    );
  }
  return entries;
}

function commentBatch(cwd: string, files: readonly string[]): ParsedEntry[] {
  const args = [
    "run",
    "--lang",
    "rust",
    "--kind",
    commentKinds,
    "--json=stream",
    ...walkArgs,
    ...fileArgs(files),
  ];
  const result = spawnSync("ast-grep", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 1024 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error("could not run ast-grep", { cause: result.error });
  }
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(`ast-grep run failed: ${result.stderr.trim()}`);
  }
  const entries: ParsedEntry[] = [];
  parseStream(result.stdout, (entry) => {
    entries.push(entry);
  });
  return entries;
}

function createAccumulator(): Accumulator {
  return {
    counts: new Map(),
    seen: new Set(),
    records: [],
    unsafeRanges: new Map(),
  };
}

function recordMatch(
  accumulator: Accumulator,
  file: string,
  ruleId: string,
  range: ParsedRange,
  message: string,
): void {
  const key = `${file}\0${ruleId}\0${range.startByte}\0${range.endByte}`;
  if (accumulator.seen.has(key)) {
    return;
  }
  accumulator.seen.add(key);
  add(accumulator.counts, file, ruleId);
  accumulator.records.push({
    file,
    ruleId,
    startByte: range.startByte,
    endByte: range.endByte,
    line: range.line,
    message,
  });
}

function isIdentifierStart(char: string): boolean {
  return /[A-Za-z_]/.test(char);
}

function isIdentifierContinue(char: string): boolean {
  return /[A-Za-z0-9_]/.test(char);
}

function skipQuoted(content: string, index: number, quote: string): number {
  let cursor = index + 1;
  while (cursor < content.length) {
    const char = content[cursor];
    if (char === "\\") {
      cursor += 2;
      continue;
    }
    if (char === quote) {
      return cursor + 1;
    }
    cursor += 1;
  }
  return content.length;
}

function skipBlockComment(content: string, index: number): number {
  let depth = 1;
  let cursor = index + 2;
  while (cursor < content.length && depth > 0) {
    if (content.startsWith("/*", cursor)) {
      depth += 1;
      cursor += 2;
      continue;
    }
    if (content.startsWith("*/", cursor)) {
      depth -= 1;
      cursor += 2;
      continue;
    }
    cursor += 1;
  }
  return cursor;
}

function rawStringHashCount(content: string, index: number): number | null {
  let cursor = index;
  const first = content[cursor];
  if (first === "r") {
    cursor += 1;
  } else if ((first === "b" || first === "c") && content[cursor + 1] === "r") {
    cursor += 2;
  } else {
    return null;
  }
  let hashes = 0;
  while (content[cursor] === "#") {
    hashes += 1;
    cursor += 1;
  }
  return content[cursor] === '"' ? hashes : null;
}

function skipRawString(content: string, index: number, hashes: number): number {
  let cursor = index;
  if (content[cursor] === "r") {
    cursor += 1;
  } else {
    cursor += 2;
  }
  cursor += hashes + 1;
  while (cursor < content.length) {
    if (content[cursor] === '"') {
      let end = cursor + 1;
      let matched = 0;
      while (matched < hashes && content[end] === "#") {
        matched += 1;
        end += 1;
      }
      if (matched === hashes) {
        return end;
      }
    }
    cursor += 1;
  }
  return content.length;
}

function skipCharLiteral(content: string, index: number): number | null {
  const cursor = index + 1;
  if (cursor >= content.length) {
    return null;
  }
  if (content[cursor] === "\\") {
    let current = cursor + 1;
    while (current < content.length) {
      if (content[current] === "\\") {
        current += 2;
        continue;
      }
      if (content[current] === "'") {
        return current + 1;
      }
      if (content[current] === "\n") {
        return null;
      }
      current += 1;
    }
    return null;
  }
  const code = content.codePointAt(cursor);
  const width = code !== undefined && code > 0xffff ? 2 : 1;
  return content[cursor + width] === "'" ? cursor + width + 1 : null;
}

function lexIdentifiers(content: string): LexedIdentifier[] {
  const tokens: LexedIdentifier[] = [];
  let cursor = 0;
  while (cursor < content.length) {
    const char = content[cursor] ?? "";
    if (content.startsWith("//", cursor)) {
      const newline = content.indexOf("\n", cursor + 2);
      cursor = newline === -1 ? content.length : newline + 1;
      continue;
    }
    if (content.startsWith("/*", cursor)) {
      cursor = skipBlockComment(content, cursor);
      continue;
    }
    const hashes = rawStringHashCount(content, cursor);
    if (hashes !== null) {
      cursor = skipRawString(content, cursor, hashes);
      continue;
    }
    if ((char === "b" || char === "c") && content[cursor + 1] === '"') {
      cursor = skipQuoted(content, cursor + 1, '"');
      continue;
    }
    if ((char === "b" || char === "c") && content[cursor + 1] === "'") {
      const end = skipCharLiteral(content, cursor + 1);
      cursor = end ?? cursor + 2;
      continue;
    }
    if (char === '"') {
      cursor = skipQuoted(content, cursor, '"');
      continue;
    }
    if (char === "'") {
      const end = skipCharLiteral(content, cursor);
      cursor = end ?? cursor + 1;
      continue;
    }
    if (isIdentifierStart(char)) {
      let end = cursor + 1;
      while (end < content.length && isIdentifierContinue(content[end] ?? "")) {
        end += 1;
      }
      const word = content.slice(cursor, end);
      if (
        word === "r" &&
        content[end] === "#" &&
        isIdentifierStart(content[end + 1] ?? "")
      ) {
        let rawEnd = end + 2;
        while (
          rawEnd < content.length &&
          isIdentifierContinue(content[rawEnd] ?? "")
        ) {
          rawEnd += 1;
        }
        tokens.push({
          text: content.slice(cursor, rawEnd),
          start: cursor,
          end: rawEnd,
        });
        cursor = rawEnd;
        continue;
      }
      tokens.push({ text: word, start: cursor, end });
      cursor = end;
      continue;
    }
    cursor += 1;
  }
  return tokens;
}

function lineOf(content: string, index: number): number {
  let line = 0;
  for (let cursor = 0; cursor < index; cursor += 1) {
    if (content[cursor] === "\n") {
      line += 1;
    }
  }
  return line;
}

function addUnsafeTokenMatches(
  root: string,
  files: readonly string[],
  accumulator: Accumulator,
): void {
  for (const file of files) {
    const content = readFileSync(join(root, file), "utf8");
    const tokens = lexIdentifiers(content).filter(
      (token) => token.text === "unsafe",
    );
    if (tokens.length === 0) {
      continue;
    }
    const ranges = accumulator.unsafeRanges.get(file) ?? [];
    for (const token of tokens) {
      const startByte = Buffer.byteLength(
        content.slice(0, token.start),
        "utf8",
      );
      const endByte =
        startByte +
        Buffer.byteLength(content.slice(token.start, token.end), "utf8");
      const covered = ranges.some(
        (range) => range.startByte <= startByte && endByte <= range.endByte,
      );
      if (covered) {
        continue;
      }
      recordMatch(
        accumulator,
        file,
        "rs-no-unsafe",
        {
          line: lineOf(content, token.start),
          startByte,
          endByte,
        },
        noUnsafeMessage,
      );
    }
  }
}

function sortRecords(records: readonly MatchRecord[]): MatchRecord[] {
  return [...records].sort((left, right) => {
    if (left.file !== right.file) {
      return left.file < right.file ? -1 : 1;
    }
    if (left.line !== right.line) {
      return left.line - right.line;
    }
    if (left.startByte !== right.startByte) {
      return left.startByte - right.startByte;
    }
    if (left.ruleId !== right.ruleId) {
      return left.ruleId < right.ruleId ? -1 : 1;
    }
    return left.endByte - right.endByte;
  });
}

export function scan(ctx: PackContext): ScanResult {
  return withRuleConfig(ctx, (config) => {
    const files = collectRustFiles(ctx);
    if (files.length === 0) {
      return { counts: new Map(), diagnostics: [] };
    }
    const accumulator = createAccumulator();
    for (const group of batch(files)) {
      for (const entry of scanBatch(ctx.root, config, group)) {
        if (entry.ruleId === null) {
          throw new Error("unexpected ast-grep output: missing ruleId");
        }
        if (entry.ruleId === "rs-no-unsafe") {
          const ranges = accumulator.unsafeRanges.get(entry.file) ?? [];
          ranges.push(entry.range);
          accumulator.unsafeRanges.set(entry.file, ranges);
        }
        if (entry.ruleId === "rs-no-comments") {
          continue;
        }
        if (entry.severity !== null && entry.severity !== "error") {
          continue;
        }
        recordMatch(
          accumulator,
          entry.file,
          entry.ruleId,
          entry.range,
          entry.message ?? entry.ruleId,
        );
      }
      for (const entry of commentBatch(ctx.root, group)) {
        const isComment =
          entry.text.startsWith("//") || entry.text.startsWith("/*");
        if (isComment) {
          recordMatch(
            accumulator,
            entry.file,
            "rs-no-comments",
            entry.range,
            noCommentsMessage,
          );
          continue;
        }
        for (const token of lexIdentifiers(entry.text)) {
          if (!docIdentifierPattern.test(token.text)) {
            continue;
          }
          const startByte =
            entry.range.startByte +
            Buffer.byteLength(entry.text.slice(0, token.start), "utf8");
          const endByte =
            startByte +
            Buffer.byteLength(entry.text.slice(token.start, token.end), "utf8");
          recordMatch(
            accumulator,
            entry.file,
            "rs-no-comments",
            {
              line: entry.range.line + lineOf(entry.text, token.start),
              startByte,
              endByte,
            },
            noCommentsMessage,
          );
        }
      }
    }
    addUnsafeTokenMatches(ctx.root, files, accumulator);
    const records = sortRecords(accumulator.records);
    return {
      counts: accumulator.counts,
      diagnostics: records.map(
        (record) =>
          `${record.file}:${record.line + 1}: ${record.ruleId}: ${record.message}`,
      ),
    };
  });
}

export function suppressions(): string[] {
  return [];
}
