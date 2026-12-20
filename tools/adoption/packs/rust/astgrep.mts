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

const noPanicMessage =
  "Do not panic or swallow fallible results in Rust: never call or reference `unwrap`, `expect`, `unwrap_unchecked`, `unwrap_err`, `expect_err` or `unwrap_err_unchecked` (including UFCS and `r#` names), never invoke `panic!`, `todo!`, `unimplemented!`, `unreachable!` or `dbg!` (including qualified and raw names), never leave an `Err(...)` match or `if let` arm with an empty or unit body, and never discard a call, macro or `await` with `let _ = ...;` or `_ = ...;`. Propagate errors with `?` or return them; assertions are allowed but their arguments are still audited.";

const noShadowPreludeMessage =
  "Do not shadow the Rust prelude in declarations, imports, parameters, generic parameters or bindings: rename so `Result`, `Ok`, `Err`, `Option`, `Some` and `None` are not introduced, and do not redefine the macros `panic`, `todo`, `unimplemented`, `unreachable`, `dbg`, `assert`, `assert_eq`, `assert_ne`, `debug_assert`, `debug_assert_eq` or `debug_assert_ne` with `macro_rules!`. Uses of the prelude variants in patterns (`None`, `Some(_)`, `Ok(v)`, `Err(e)`) are allowed.";

const panicRuleId = "rs-no-panic-or-swallowed-err";
const shadowRuleId = "rs-no-shadow-prelude";

const panicMethodNames = new Set([
  "unwrap",
  "expect",
  "unwrap_unchecked",
  "unwrap_err",
  "expect_err",
  "unwrap_err_unchecked",
]);

const panicMacroNames = new Set([
  "panic",
  "todo",
  "unimplemented",
  "unreachable",
  "dbg",
]);

const shadowPreludeNames = new Set([
  "Result",
  "Ok",
  "Err",
  "Option",
  "Some",
  "None",
]);

const shadowBindingNames = new Set(["Result", "Ok", "Err", "Option", "Some"]);

const shadowMacroNames = new Set([
  "panic",
  "todo",
  "unimplemented",
  "unreachable",
  "dbg",
  "assert",
  "assert_eq",
  "assert_ne",
  "debug_assert",
  "debug_assert_eq",
  "debug_assert_ne",
]);

const declarationKeywords = new Set([
  "struct",
  "enum",
  "union",
  "trait",
  "type",
  "fn",
  "const",
  "static",
  "mod",
]);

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
  readonly matchedRanges: Map<string, ParsedRange[]>;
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
    matchedRanges: new Map(),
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

function normalizedIdentifier(text: string): string {
  return text.startsWith("r#") ? text.slice(2) : text;
}

function rangeKey(file: string, ruleId: string): string {
  return `${file}\0${ruleId}`;
}

function addMatchedRange(
  accumulator: Accumulator,
  file: string,
  ruleId: string,
  range: ParsedRange,
): void {
  const key = rangeKey(file, ruleId);
  const ranges = accumulator.matchedRanges.get(key) ?? [];
  ranges.push(range);
  accumulator.matchedRanges.set(key, ranges);
}

function isCoveredMatch(
  accumulator: Accumulator,
  file: string,
  ruleId: string,
  startByte: number,
  endByte: number,
): boolean {
  const ranges = accumulator.matchedRanges.get(rangeKey(file, ruleId)) ?? [];
  return ranges.some(
    (range) => range.startByte <= startByte && endByte <= range.endByte,
  );
}

function tokenRange(content: string, token: LexedIdentifier): ParsedRange {
  const startByte = Buffer.byteLength(content.slice(0, token.start), "utf8");
  const endByte =
    startByte +
    Buffer.byteLength(content.slice(token.start, token.end), "utf8");
  return { line: lineOf(content, token.start), startByte, endByte };
}

function nextNonWhitespace(content: string, index: number): number {
  let cursor = index;
  while (cursor < content.length && /\s/.test(content[cursor] ?? "")) {
    cursor += 1;
  }
  return cursor;
}

function previousNonWhitespace(content: string, index: number): number {
  let cursor = index - 1;
  while (cursor >= 0 && /\s/.test(content[cursor] ?? "")) {
    cursor -= 1;
  }
  return cursor;
}

function followedByDoubleColon(content: string, index: number): boolean {
  const next = nextNonWhitespace(content, index);
  return content[next] === ":" && content[next + 1] === ":";
}

interface ClosureEvent {
  readonly char: string;
  readonly position: number;
}

function closureEvents(content: string): ClosureEvent[] {
  const events: ClosureEvent[] = [];
  const tracked = "|()[]{}<>";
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
    if (content.startsWith("||", cursor)) {
      cursor += 2;
      continue;
    }
    if (tracked.includes(char)) {
      events.push({ char, position: cursor });
    }
    cursor += 1;
  }
  return events;
}

function opensClosureParameters(content: string, position: number): boolean {
  const previous = previousNonWhitespace(content, position);
  if (previous < 0) {
    return false;
  }
  const char = content[previous] ?? "";
  if ("=([{,;:>".includes(char)) {
    return true;
  }
  if (!/[A-Za-z_]/.test(char)) {
    return false;
  }
  let start = previous;
  while (start >= 0 && /[A-Za-z0-9_]/.test(content[start] ?? "")) {
    start -= 1;
  }
  const word = content.slice(start + 1, previous + 1);
  return (
    word === "move" ||
    word === "async" ||
    word === "static" ||
    word === "return" ||
    word === "yield" ||
    word === "break"
  );
}

function isMemberAccess(content: string, index: number): boolean {
  const previous = previousNonWhitespace(content, index);
  if (previous < 0) {
    return false;
  }
  const char = content[previous] ?? "";
  if (char === ".") {
    return true;
  }
  if (char === ":") {
    const before = previousNonWhitespace(content, previous);
    return before >= 0 && content[before] === ":";
  }
  return false;
}

function addPanicTokenMatches(
  root: string,
  files: readonly string[],
  accumulator: Accumulator,
): void {
  for (const file of files) {
    const content = readFileSync(join(root, file), "utf8");
    for (const token of lexIdentifiers(content)) {
      const name = normalizedIdentifier(token.text);
      const bang = nextNonWhitespace(content, token.end);
      const isMethod =
        panicMethodNames.has(name) && isMemberAccess(content, token.start);
      const isMacro =
        panicMacroNames.has(name) &&
        content[bang] === "!" &&
        content[bang + 1] !== "=";
      if (!isMethod && !isMacro) {
        continue;
      }
      const range = tokenRange(content, token);
      if (
        isCoveredMatch(
          accumulator,
          file,
          panicRuleId,
          range.startByte,
          range.endByte,
        )
      ) {
        continue;
      }
      recordMatch(accumulator, file, panicRuleId, range, noPanicMessage);
    }
  }
}

function addShadowTokenMatches(
  root: string,
  files: readonly string[],
  accumulator: Accumulator,
): void {
  for (const file of files) {
    const content = readFileSync(join(root, file), "utf8");
    const tokens = lexIdentifiers(content);
    const events = closureEvents(content);
    let eventIndex = 0;
    let inClosureParameters = false;
    let closureDepth = 0;
    let useSeen = false;
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      if (token === undefined) {
        continue;
      }
      while (eventIndex < events.length) {
        const event = events[eventIndex];
        if (event === undefined || event.position >= token.start) {
          break;
        }
        eventIndex += 1;
        if (event.char === "|") {
          if (inClosureParameters) {
            inClosureParameters = false;
            closureDepth = 0;
          } else if (opensClosureParameters(content, event.position)) {
            inClosureParameters = true;
            closureDepth = 0;
          }
          continue;
        }
        if (!inClosureParameters) {
          continue;
        }
        if (
          event.char === "(" ||
          event.char === "[" ||
          event.char === "{" ||
          event.char === "<"
        ) {
          closureDepth += 1;
        } else {
          closureDepth = Math.max(0, closureDepth - 1);
        }
      }
      const previous = index > 0 ? tokens[index - 1] : undefined;
      const next = index + 1 < tokens.length ? tokens[index + 1] : undefined;
      const between = content.slice(previous?.end ?? 0, token.start);
      if (between.includes(";")) {
        useSeen = false;
      }
      const name = normalizedIdentifier(token.text);
      const previousName =
        previous === undefined ? "" : normalizedIdentifier(previous.text);
      const nextName =
        next === undefined ? "" : normalizedIdentifier(next.text);
      if (name === "use") {
        useSeen = true;
      }
      const isPrelude = shadowPreludeNames.has(name);
      const isMacro = shadowMacroNames.has(name);
      if (!isPrelude && !isMacro) {
        continue;
      }
      const range = tokenRange(content, token);
      if (
        isCoveredMatch(
          accumulator,
          file,
          shadowRuleId,
          range.startByte,
          range.endByte,
        )
      ) {
        continue;
      }
      const macroRedefinition =
        isMacro && previousName === "macro_rules" && between.includes("!");
      if (macroRedefinition) {
        recordMatch(
          accumulator,
          file,
          shadowRuleId,
          range,
          noShadowPreludeMessage,
        );
        continue;
      }
      if (!isPrelude) {
        continue;
      }
      if (declarationKeywords.has(previousName)) {
        recordMatch(
          accumulator,
          file,
          shadowRuleId,
          range,
          noShadowPreludeMessage,
        );
        continue;
      }
      const after = nextNonWhitespace(content, token.end);
      const before = previousNonWhitespace(content, token.start);
      const beforeChar = before >= 0 ? (content[before] ?? "") : "";
      const afterChar = content[after] ?? "";
      const afterNext = content[after + 1] ?? "";
      const boundName = shadowBindingNames.has(name);
      const letOrForBinding =
        boundName &&
        (previousName === "let" || previousName === "for") &&
        afterChar !== "(" &&
        afterChar !== "{" &&
        afterChar !== ":" &&
        afterChar !== "|" &&
        afterChar !== ",";
      const parameterBinding =
        boundName &&
        afterChar === ":" &&
        afterNext !== ":" &&
        (beforeChar === "(" ||
          beforeChar === "," ||
          beforeChar === "|" ||
          beforeChar === "<");
      const pipeBinding =
        boundName &&
        inClosureParameters &&
        closureDepth === 0 &&
        (beforeChar === "|" || beforeChar === ",") &&
        (afterChar === "|" || afterChar === ",");
      const useBinding =
        useSeen &&
        nextName !== "as" &&
        !parameterBinding &&
        !followedByDoubleColon(content, token.end);
      if (letOrForBinding || parameterBinding || pipeBinding || useBinding) {
        recordMatch(
          accumulator,
          file,
          shadowRuleId,
          range,
          noShadowPreludeMessage,
        );
      }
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
        if (entry.ruleId === panicRuleId || entry.ruleId === shadowRuleId) {
          addMatchedRange(accumulator, entry.file, entry.ruleId, entry.range);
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
    addPanicTokenMatches(ctx.root, files, accumulator);
    addShadowTokenMatches(ctx.root, files, accumulator);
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
