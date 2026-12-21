import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface RustManifest {
  readonly packageName: string;
  readonly libName: string | null;
  readonly cratePrefixes: ReadonlySet<string>;
}

interface ParserState {
  readonly text: string;
  index: number;
}

interface InlineEntry {
  readonly path: readonly string[];
  readonly value: ValueToken;
}

interface ValueToken {
  readonly kind: "string" | "other";
  readonly value: string;
  readonly entries?: readonly InlineEntry[];
}

interface ManifestValues {
  packageName: string | null;
  libName: string | null;
}

const manifestFile = "Cargo.toml";

function manifestError(message: string, cause?: unknown): Error {
  const base = `${manifestFile}: ${message}`;
  if (cause === undefined) {
    return new Error(base);
  }
  return new Error(base, { cause });
}

function lineNumber(text: string, index: number): number {
  let line = 1;
  for (let cursor = 0; cursor < index && cursor < text.length; cursor += 1) {
    if (text[cursor] === "\n") {
      line += 1;
    }
  }
  return line;
}

function invalidSyntax(parser: ParserState, detail: string): Error {
  return manifestError(
    `invalid TOML at line ${lineNumber(parser.text, parser.index)}: ${detail}`,
  );
}

function isSpace(char: string): boolean {
  return char === " " || char === "\t" || char === "\r";
}

function skipInlineSpace(parser: ParserState): void {
  while (parser.index < parser.text.length) {
    const char = parser.text[parser.index] ?? "";
    if (!isSpace(char)) {
      break;
    }
    parser.index += 1;
  }
}

function skipComment(parser: ParserState): void {
  if (parser.text[parser.index] !== "#") {
    return;
  }
  while (
    parser.index < parser.text.length &&
    parser.text[parser.index] !== "\n"
  ) {
    parser.index += 1;
  }
}

function skipAllSpace(parser: ParserState): void {
  while (parser.index < parser.text.length) {
    const char = parser.text[parser.index] ?? "";
    if (isSpace(char) || char === "\n") {
      parser.index += 1;
      continue;
    }
    if (char === "#") {
      skipComment(parser);
      continue;
    }
    break;
  }
}

function consumeNewline(parser: ParserState): void {
  skipInlineSpace(parser);
  skipComment(parser);
  if (parser.index >= parser.text.length) {
    return;
  }
  if (parser.text[parser.index] !== "\n") {
    throw invalidSyntax(parser, "expected a newline");
  }
  parser.index += 1;
}

function decodeBasicEscape(parser: ParserState, multiline: boolean): string {
  if (multiline) {
    let lineEnd = parser.index;
    while (parser.text[lineEnd] === " " || parser.text[lineEnd] === "\t") {
      lineEnd += 1;
    }
    let lineBreak = 0;
    if (parser.text[lineEnd] === "\n") {
      lineBreak = 1;
    } else if (
      parser.text[lineEnd] === "\r" &&
      parser.text[lineEnd + 1] === "\n"
    ) {
      lineBreak = 2;
    }
    if (lineBreak > 0) {
      parser.index = lineEnd + lineBreak;
      while (parser.index < parser.text.length) {
        const char = parser.text[parser.index] ?? "";
        if (char === " " || char === "\t" || char === "\n") {
          parser.index += 1;
          continue;
        }
        if (char === "\r") {
          if (parser.text[parser.index + 1] === "\n") {
            parser.index += 2;
            continue;
          }
          throw invalidSyntax(
            parser,
            "invalid carriage return after line continuation",
          );
        }
        break;
      }
      return "";
    }
  }
  const escape = parser.text[parser.index];
  parser.index += 1;
  if (escape === undefined) {
    throw invalidSyntax(parser, "unterminated escape sequence");
  }
  if (escape === "b") {
    return "\b";
  }
  if (escape === "t") {
    return "\t";
  }
  if (escape === "n") {
    return "\n";
  }
  if (escape === "f") {
    return "\f";
  }
  if (escape === "r") {
    return "\r";
  }
  if (escape === '"' || escape === "\\") {
    return escape;
  }
  if (escape === "u" || escape === "U") {
    const length = escape === "u" ? 4 : 8;
    const hex = parser.text.slice(parser.index, parser.index + length);
    if (!new RegExp(`^[0-9A-Fa-f]{${length}}$`).test(hex)) {
      throw invalidSyntax(parser, "invalid unicode escape sequence");
    }
    parser.index += length;
    return String.fromCodePoint(Number.parseInt(hex, 16));
  }
  throw invalidSyntax(parser, `invalid escape sequence \\${escape}`);
}

function parseBasicString(parser: ParserState, multiline: boolean): string {
  if (multiline) {
    parser.index += 3;
    if (parser.text.startsWith("\r\n", parser.index)) {
      parser.index += 2;
    } else if (parser.text[parser.index] === "\n") {
      parser.index += 1;
    }
  } else {
    parser.index += 1;
  }
  let output = "";
  while (parser.index < parser.text.length) {
    if (multiline && parser.text.startsWith('"""', parser.index)) {
      parser.index += 3;
      return output;
    }
    const char = parser.text[parser.index] ?? "";
    if (!multiline && char === '"') {
      parser.index += 1;
      return output;
    }
    if (!multiline && (char === "\n" || char === "\r")) {
      throw invalidSyntax(parser, "newline inside a single-line string");
    }
    if (char === "\\") {
      parser.index += 1;
      output += decodeBasicEscape(parser, multiline);
      continue;
    }
    output += char;
    parser.index += 1;
  }
  throw invalidSyntax(parser, "unterminated string");
}

function parseLiteralString(parser: ParserState, multiline: boolean): string {
  const quote = parser.text[parser.index] ?? "'";
  if (multiline) {
    parser.index += 3;
    if (parser.text.startsWith("\r\n", parser.index)) {
      parser.index += 2;
    } else if (parser.text[parser.index] === "\n") {
      parser.index += 1;
    }
  } else {
    parser.index += 1;
  }
  const start = parser.index;
  while (parser.index < parser.text.length) {
    if (multiline && parser.text.startsWith("'''", parser.index)) {
      const content = parser.text.slice(start, parser.index);
      parser.index += 3;
      return content;
    }
    const char = parser.text[parser.index] ?? "";
    if (!multiline && char === quote) {
      const content = parser.text.slice(start, parser.index);
      parser.index += 1;
      return content;
    }
    if (!multiline && (char === "\n" || char === "\r")) {
      throw invalidSyntax(parser, "newline inside a single-line string");
    }
    parser.index += 1;
  }
  throw invalidSyntax(parser, "unterminated literal string");
}

function parseString(parser: ParserState): string {
  const char = parser.text[parser.index];
  if (char === '"') {
    if (parser.text.startsWith('"""', parser.index)) {
      return parseBasicString(parser, true);
    }
    return parseBasicString(parser, false);
  }
  if (char === "'") {
    if (parser.text.startsWith("'''", parser.index)) {
      return parseLiteralString(parser, true);
    }
    return parseLiteralString(parser, false);
  }
  throw invalidSyntax(parser, "expected a string");
}

function isBareKeyChar(char: string): boolean {
  return /[A-Za-z0-9_-]/.test(char);
}

function parseKeySegment(parser: ParserState): string {
  skipInlineSpace(parser);
  const char = parser.text[parser.index];
  if (char === '"' || char === "'") {
    return parseString(parser);
  }
  const start = parser.index;
  while (parser.index < parser.text.length) {
    const current = parser.text[parser.index] ?? "";
    if (!isBareKeyChar(current)) {
      break;
    }
    parser.index += 1;
  }
  if (parser.index === start) {
    throw invalidSyntax(parser, "expected a key");
  }
  return parser.text.slice(start, parser.index);
}

function parseKeyPath(parser: ParserState): string[] {
  const segments: string[] = [];
  segments.push(parseKeySegment(parser));
  while (true) {
    skipInlineSpace(parser);
    if (parser.text[parser.index] !== ".") {
      break;
    }
    parser.index += 1;
    segments.push(parseKeySegment(parser));
  }
  return segments;
}

function parseValue(parser: ParserState): ValueToken {
  skipInlineSpace(parser);
  const char = parser.text[parser.index];
  if (char === '"' || char === "'") {
    return { kind: "string", value: parseString(parser) };
  }
  if (char === "[") {
    parser.index += 1;
    while (true) {
      skipAllSpace(parser);
      if (parser.index >= parser.text.length) {
        throw invalidSyntax(parser, "unterminated array");
      }
      if (parser.text[parser.index] === "]") {
        parser.index += 1;
        return { kind: "other", value: "" };
      }
      parseValue(parser);
      skipAllSpace(parser);
      const separator = parser.text[parser.index];
      if (separator === ",") {
        parser.index += 1;
        continue;
      }
      if (separator === "]") {
        parser.index += 1;
        return { kind: "other", value: "" };
      }
      throw invalidSyntax(parser, "expected , or ] in array");
    }
  }
  if (char === "{") {
    parser.index += 1;
    const entries: InlineEntry[] = [];
    while (true) {
      skipInlineSpace(parser);
      if (parser.index >= parser.text.length) {
        throw invalidSyntax(parser, "unterminated inline table");
      }
      if (parser.text[parser.index] === "}") {
        parser.index += 1;
        return { kind: "other", value: "", entries };
      }
      const path = parseKeyPath(parser);
      skipInlineSpace(parser);
      if (parser.text[parser.index] !== "=") {
        throw invalidSyntax(parser, "expected = in inline table");
      }
      parser.index += 1;
      const value = parseValue(parser);
      entries.push({ path, value });
      skipInlineSpace(parser);
      const separator = parser.text[parser.index];
      if (separator === ",") {
        parser.index += 1;
        continue;
      }
      if (separator === "}") {
        parser.index += 1;
        return { kind: "other", value: "", entries };
      }
      throw invalidSyntax(parser, "expected , or } in inline table");
    }
  }
  const start = parser.index;
  while (parser.index < parser.text.length) {
    const current = parser.text[parser.index] ?? "";
    if (
      current === "\n" ||
      current === "\r" ||
      current === "#" ||
      current === "," ||
      current === "]" ||
      current === "}"
    ) {
      break;
    }
    parser.index += 1;
  }
  const raw = parser.text.slice(start, parser.index).trim();
  if (raw === "") {
    throw invalidSyntax(parser, "expected a value");
  }
  return { kind: "other", value: raw };
}

function startsWithKey(path: readonly string[], key: string): boolean {
  return path[0] === key;
}

function isWorkspacePath(path: readonly string[]): boolean {
  if (startsWithKey(path, "workspace")) {
    return true;
  }
  return path.length >= 2 && path[0] === "package" && path[1] === "workspace";
}

function rejectWorkspace(parser: ParserState): never {
  throw manifestError(
    `Cargo workspaces are not supported (line ${lineNumber(parser.text, parser.index)}); keep a single package with [package] and remove every workspace section or key`,
  );
}

function parseTableHeader(parser: ParserState): string[] {
  if (parser.text[parser.index] !== "[") {
    throw invalidSyntax(parser, "expected a table header");
  }
  parser.index += 1;
  const arrayTable = parser.text[parser.index] === "[";
  if (arrayTable) {
    parser.index += 1;
  }
  const path = parseKeyPath(parser);
  skipInlineSpace(parser);
  if (parser.text[parser.index] !== "]") {
    throw invalidSyntax(parser, "expected ] to close the table header");
  }
  parser.index += 1;
  if (arrayTable) {
    if (parser.text[parser.index] !== "]") {
      throw invalidSyntax(parser, "expected ]] to close the table header");
    }
    parser.index += 1;
  }
  if (isWorkspacePath(path)) {
    rejectWorkspace(parser);
  }
  consumeNewline(parser);
  return path;
}

function setRelevantValue(
  values: ManifestValues,
  seen: Set<string>,
  name: "packageName" | "libName",
  path: string,
  token: ValueToken,
  parser: ParserState,
): void {
  if (seen.has(path)) {
    throw manifestError(
      `duplicate or ambiguous "${path}" at line ${lineNumber(parser.text, parser.index)}`,
    );
  }
  seen.add(path);
  if (token.kind !== "string" || token.value === "") {
    throw manifestError(`"${path}" must be a non-empty string`);
  }
  if (name === "packageName") {
    values.packageName = token.value;
  } else {
    values.libName = token.value;
  }
}

function recordRelevantValues(
  values: ManifestValues,
  seen: Set<string>,
  fullPath: readonly string[],
  value: ValueToken,
  parser: ParserState,
): void {
  if (isWorkspacePath(fullPath)) {
    rejectWorkspace(parser);
  }
  if (
    fullPath.length === 2 &&
    fullPath[0] === "package" &&
    fullPath[1] === "name"
  ) {
    setRelevantValue(
      values,
      seen,
      "packageName",
      "package.name",
      value,
      parser,
    );
    return;
  }
  if (
    fullPath.length === 2 &&
    fullPath[0] === "lib" &&
    fullPath[1] === "name"
  ) {
    setRelevantValue(values, seen, "libName", "lib.name", value, parser);
    return;
  }
  if (value.entries !== undefined) {
    for (const entry of value.entries) {
      recordRelevantValues(
        values,
        seen,
        fullPath.concat(entry.path),
        entry.value,
        parser,
      );
    }
  }
}

function parseDocument(text: string): ManifestValues {
  const parser: ParserState = { text, index: 0 };
  if (parser.text.startsWith("\uFEFF")) {
    parser.index = 1;
  }
  const values: ManifestValues = { packageName: null, libName: null };
  const seen = new Set<string>();
  let currentTable: string[] = [];
  while (true) {
    skipAllSpace(parser);
    if (parser.index >= parser.text.length) {
      break;
    }
    if (parser.text[parser.index] === "[") {
      currentTable = parseTableHeader(parser);
      continue;
    }
    const keyPath = parseKeyPath(parser);
    skipInlineSpace(parser);
    if (parser.text[parser.index] !== "=") {
      throw invalidSyntax(parser, "expected = after a key");
    }
    parser.index += 1;
    const value = parseValue(parser);
    consumeNewline(parser);
    const fullPath = currentTable.concat(keyPath);
    recordRelevantValues(values, seen, fullPath, value, parser);
  }
  return values;
}

function normalizeCrateName(name: string): string {
  return name.replaceAll("-", "_");
}

export function readManifest(root: string): RustManifest {
  const path = join(root, manifestFile);
  let content: string;
  try {
    content = readFileSync(path, "utf8");
  } catch (error) {
    throw manifestError(
      'missing at the repository root; add a single-package Cargo.toml with [package] name before enabling the "rust" pack',
      error,
    );
  }
  const values = parseDocument(content);
  if (values.packageName === null) {
    throw manifestError(
      'missing "package.name"; add [package] with a non-empty name before enabling the "rust" pack',
    );
  }
  const packageName = normalizeCrateName(values.packageName);
  const libName =
    values.libName === null ? null : normalizeCrateName(values.libName);
  const cratePrefixes = new Set<string>([packageName]);
  if (libName !== null) {
    cratePrefixes.add(libName);
  }
  return { packageName, libName, cratePrefixes };
}
