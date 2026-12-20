import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PackContext } from "../../core/pack.mts";

export interface SyntaxEntry {
  readonly file: string;
  readonly text: string;
  readonly line: number;
  readonly startByte: number;
  readonly endByte: number;
  readonly category: "attribute" | "syntax";
}

interface BoundaryMatch {
  readonly file: string;
  readonly ruleId: string;
  readonly startByte: number;
  readonly endByte: number;
  readonly line: number;
  readonly message: string;
}

interface LexedIdentifier {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

interface UseToken {
  readonly kind: "ident" | "punct";
  readonly text: string;
}

interface UseLeaf {
  readonly segments: string[];
  readonly alias: string | null;
  readonly glob: boolean;
}

interface ParsedUse {
  readonly exported: boolean;
  readonly leaves: UseLeaf[];
}

interface FeatureInfo {
  readonly name: string;
  readonly rootFiles: Set<string>;
  readonly memberFiles: Set<string>;
  readonly submodules: Set<string>;
  readonly exports: Map<string, string>;
}

interface FileSyntax {
  readonly attributes: SyntaxEntry[];
  readonly mods: SyntaxEntry[];
  readonly uses: SyntaxEntry[];
  readonly items: SyntaxEntry[];
  readonly scoped: SyntaxEntry[];
}

interface ResolveContext {
  readonly moduleSegments: readonly string[];
  readonly aliases: ReadonlyMap<string, string[]>;
  readonly cratePrefixes: ReadonlySet<string>;
}

const boundaryRuleId = "rs-feature-boundaries";

const pathAttributeMessage =
  "Rust feature boundaries forbid `#[path = ...]` and `#![path = ...]` attributes (including raw `r#path` and attributes inside `cfg_attr`); keep each module at its normal file path.";
const includeMessage =
  "Rust feature boundaries forbid `include!(...)` in source files; move the included code into a real module file.";
const featureModMessage =
  "Modules inside a feature must stay private and use a separate file (`mod name;`); visibility modifiers on `mod` and inline `mod name { ... }` bodies outside `#[cfg(test)]` are forbidden.";
const sharedMessage =
  "Files under shared cannot reference `features` (including a feature root); keep shared independent of features.";
const featureRootMessage =
  "Use-of-feature boundary violation: access another feature only through its root public exports; feature submodules, private root items and unresolved root names are not reachable from outside the feature.";
const globMessage =
  "Rust feature boundaries forbid glob imports of `features` or of another feature (`features::*`, `features::<name>::*`).";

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

function normalizeIdentifier(text: string): string {
  return text.startsWith("r#") ? text.slice(2) : text;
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

function nextNonWhitespace(content: string, index: number): number {
  let cursor = index;
  while (cursor < content.length && /\s/.test(content[cursor] ?? "")) {
    cursor += 1;
  }
  return cursor;
}

function byteToIndex(content: string, byteLength: number): number {
  const buffer = Buffer.from(content, "utf8");
  const limit = Math.min(byteLength, buffer.length);
  return buffer.subarray(0, limit).toString("utf8").length;
}

function braceDepthAt(content: string, limit: number): number {
  let depth = 0;
  let cursor = 0;
  while (cursor < limit && cursor < content.length) {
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
    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth = Math.max(0, depth - 1);
    }
    cursor += 1;
  }
  return depth;
}

function parsePathSegments(text: string): string[] {
  const segments: string[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const char = text[cursor] ?? "";
    if (/\s/.test(char) || char === ":") {
      cursor += 1;
      continue;
    }
    if (char === "<") {
      let depth = 1;
      cursor += 1;
      while (cursor < text.length && depth > 0) {
        const current = text[cursor] ?? "";
        if (current === "<") {
          depth += 1;
        } else if (current === ">") {
          depth -= 1;
        }
        cursor += 1;
      }
      continue;
    }
    if (
      char === "r" &&
      text[cursor + 1] === "#" &&
      isIdentifierStart(text[cursor + 2] ?? "")
    ) {
      let end = cursor + 3;
      while (end < text.length && isIdentifierContinue(text[end] ?? "")) {
        end += 1;
      }
      segments.push(normalizeIdentifier(text.slice(cursor, end)));
      cursor = end;
      continue;
    }
    if (isIdentifierStart(char)) {
      let end = cursor + 1;
      while (end < text.length && isIdentifierContinue(text[end] ?? "")) {
        end += 1;
      }
      segments.push(normalizeIdentifier(text.slice(cursor, end)));
      cursor = end;
      continue;
    }
    cursor += 1;
  }
  return segments;
}

function tokenizeUse(text: string): UseToken[] {
  const tokens: UseToken[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const char = text[cursor] ?? "";
    if (/\s/.test(char)) {
      cursor += 1;
      continue;
    }
    if (text.startsWith("//", cursor)) {
      const newline = text.indexOf("\n", cursor + 2);
      cursor = newline === -1 ? text.length : newline + 1;
      continue;
    }
    if (text.startsWith("/*", cursor)) {
      cursor = skipBlockComment(text, cursor);
      continue;
    }
    if (text.startsWith("::", cursor)) {
      tokens.push({ kind: "punct", text: "::" });
      cursor += 2;
      continue;
    }
    if ("{}*,;()".includes(char)) {
      tokens.push({ kind: "punct", text: char });
      cursor += 1;
      continue;
    }
    if (
      char === "r" &&
      text[cursor + 1] === "#" &&
      isIdentifierStart(text[cursor + 2] ?? "")
    ) {
      let end = cursor + 3;
      while (end < text.length && isIdentifierContinue(text[end] ?? "")) {
        end += 1;
      }
      tokens.push({
        kind: "ident",
        text: normalizeIdentifier(text.slice(cursor, end)),
      });
      cursor = end;
      continue;
    }
    if (isIdentifierStart(char)) {
      let end = cursor + 1;
      while (end < text.length && isIdentifierContinue(text[end] ?? "")) {
        end += 1;
      }
      tokens.push({ kind: "ident", text: text.slice(cursor, end) });
      cursor = end;
      continue;
    }
    cursor += 1;
  }
  return tokens;
}

function parseUseText(text: string): ParsedUse {
  const tokens = tokenizeUse(text);
  let useIndex = -1;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token?.kind === "ident" && token.text === "use") {
      useIndex = index;
      break;
    }
  }
  if (useIndex === -1) {
    return { exported: false, leaves: [] };
  }
  const prefixTokens = tokens.slice(0, useIndex);
  const [firstPrefix, secondPrefix, thirdPrefix, fourthPrefix] = prefixTokens;
  const exported =
    (prefixTokens.length === 1 &&
      firstPrefix !== undefined &&
      firstPrefix.kind === "ident" &&
      firstPrefix.text === "pub") ||
    (prefixTokens.length === 4 &&
      firstPrefix !== undefined &&
      firstPrefix.text === "pub" &&
      secondPrefix !== undefined &&
      secondPrefix.text === "(" &&
      thirdPrefix !== undefined &&
      thirdPrefix.text === "crate" &&
      fourthPrefix !== undefined &&
      fourthPrefix.text === ")");
  const leaves: UseLeaf[] = [];
  let cursor = useIndex + 1;

  const addLeaf = (
    segments: string[],
    alias: string | null,
    glob: boolean,
  ): void => {
    leaves.push({ segments: [...segments], alias, glob });
  };

  function parseGroup(prefix: string[]): void {
    while (cursor < tokens.length) {
      const token = tokens[cursor];
      if (token === undefined) {
        return;
      }
      if (token.kind === "punct" && token.text === "}") {
        cursor += 1;
        return;
      }
      if (token.kind === "punct" && token.text === ",") {
        cursor += 1;
        continue;
      }
      if (token.kind === "punct" && token.text === ";") {
        return;
      }
      const before = cursor;
      parseOne(prefix);
      if (cursor === before) {
        cursor += 1;
      }
    }
  }

  function parseAsAlias(): string | null {
    const asToken = tokens[cursor];
    if (
      asToken !== undefined &&
      asToken.kind === "ident" &&
      asToken.text === "as"
    ) {
      cursor += 1;
      const aliasToken = tokens[cursor];
      if (aliasToken !== undefined && aliasToken.kind === "ident") {
        cursor += 1;
        return normalizeIdentifier(aliasToken.text);
      }
    }
    return null;
  }

  function parseOne(prefix: string[]): void {
    const segments = [...prefix];
    while (cursor < tokens.length) {
      const token = tokens[cursor];
      if (token === undefined) {
        return;
      }
      if (token.kind === "punct") {
        if (token.text === "::") {
          cursor += 1;
          continue;
        }
        if (token.text === "*") {
          addLeaf([...segments, "*"], null, true);
          cursor += 1;
          return;
        }
        if (token.text === "{") {
          cursor += 1;
          parseGroup(segments);
          return;
        }
        if (token.text === "," || token.text === ";" || token.text === "}") {
          return;
        }
        cursor += 1;
        continue;
      }
      const name = normalizeIdentifier(token.text);
      if (name === "as") {
        const alias = parseAsAlias();
        addLeaf(segments, alias, false);
        return;
      }
      const next = tokens[cursor + 1];
      if (name === "self" && !(next?.kind === "punct" && next.text === "::")) {
        cursor += 1;
        const alias = parseAsAlias();
        addLeaf(segments, alias, false);
        return;
      }
      segments.push(name);
      cursor += 1;
      const after = tokens[cursor];
      if (after?.kind === "punct" && after.text === "::") {
        cursor += 1;
        const branch = tokens[cursor];
        if (branch?.kind === "punct" && branch.text === "*") {
          addLeaf([...segments, "*"], null, true);
          cursor += 1;
          return;
        }
        if (branch?.kind === "punct" && branch.text === "{") {
          cursor += 1;
          parseGroup(segments);
          return;
        }
        continue;
      }
      if (after?.kind === "ident" && after.text === "as") {
        const alias = parseAsAlias();
        addLeaf(segments, alias, false);
        return;
      }
      addLeaf(segments, null, false);
      return;
    }
  }

  parseOne([]);
  return { exported, leaves };
}

function localNameForLeaf(
  leaf: UseLeaf,
  resolved: readonly string[] | null,
): string | null {
  if (leaf.alias !== null) {
    return leaf.alias;
  }
  if (leaf.glob) {
    return null;
  }
  const last = leaf.segments[leaf.segments.length - 1];
  if (last !== undefined && last !== "self" && last !== "*") {
    return normalizeIdentifier(last);
  }
  if (resolved !== null && resolved.length > 0) {
    return resolved[resolved.length - 1] ?? null;
  }
  return null;
}

function resolvePath(
  segments: readonly string[],
  context: ResolveContext,
): string[] | null {
  if (segments.length === 0) {
    return null;
  }
  const normalized = segments.map((segment) =>
    segment === "*" ? "*" : normalizeIdentifier(segment),
  );
  const first = normalized[0] ?? "";
  const alias = context.aliases.get(first);
  if (alias !== undefined) {
    return [...alias, ...normalized.slice(1)];
  }
  if (first === "crate") {
    return normalized.slice(1);
  }
  if (first === "self") {
    return [...context.moduleSegments, ...normalized.slice(1)];
  }
  if (first === "super") {
    const base = [...context.moduleSegments];
    let index = 0;
    while (normalized[index] === "super") {
      base.pop();
      index += 1;
    }
    return [...base, ...normalized.slice(index)];
  }
  if (context.cratePrefixes.has(first)) {
    return normalized.slice(1);
  }
  if (first === "features") {
    return normalized;
  }
  return null;
}

function moduleSegments(sourceRoot: string, file: string): string[] {
  const prefix = `${sourceRoot}/`;
  if (!file.startsWith(prefix)) {
    return [];
  }
  const relative = file.slice(prefix.length);
  const parts = relative.split("/");
  const filePart = parts[parts.length - 1] ?? "";
  const directories = parts.slice(0, -1);
  if (filePart === "lib.rs" || filePart === "main.rs") {
    return directories;
  }
  if (filePart === "mod.rs") {
    return directories;
  }
  if (!filePart.endsWith(".rs")) {
    return directories;
  }
  return [...directories, filePart.slice(0, -3)];
}

function featureMembership(
  sourceRoot: string,
  file: string,
): { readonly name: string; readonly root: boolean } | null {
  const prefix = `${sourceRoot}/features/`;
  if (!file.startsWith(prefix)) {
    return null;
  }
  const relative = file.slice(prefix.length);
  if (relative === "" || relative === "mod.rs") {
    return null;
  }
  const slash = relative.indexOf("/");
  if (slash === -1) {
    if (!relative.endsWith(".rs") || relative === ".rs") {
      return null;
    }
    return { name: relative.slice(0, -3), root: true };
  }
  const name = relative.slice(0, slash);
  if (name === "") {
    return null;
  }
  return { name, root: relative === `${name}/mod.rs` };
}

function isSharedFile(sourceRoot: string, file: string): boolean {
  return (
    file === `${sourceRoot}/shared.rs` ||
    file.startsWith(`${sourceRoot}/shared/`)
  );
}

function isModText(text: string): boolean {
  return /^\s*(?:pub\s*(?:\([^)]*\)\s*)?)?mod\s+(?:r#)?[A-Za-z_][A-Za-z0-9_]*/s.test(
    text,
  );
}

function isUseText(text: string): boolean {
  return /^\s*(?:pub\s*(?:\([^)]*\)\s*)?)?use\s+/s.test(text);
}

function isItemText(text: string): boolean {
  return /^\s*(?:pub\s*(?:\([^)]*\)\s*)?)?(?:(?:default|const|async|unsafe|extern)\b\s*(?:"[^"]*"\s*)?)*(?:fn|struct|enum|union|trait|type|const|static)\b/s.test(
    text,
  );
}

function classifyEntries(
  entries: readonly SyntaxEntry[],
): Map<string, FileSyntax> {
  const files = new Map<string, FileSyntax>();
  for (const entry of entries) {
    let syntax = files.get(entry.file);
    if (syntax === undefined) {
      syntax = {
        attributes: [],
        mods: [],
        uses: [],
        items: [],
        scoped: [],
      };
      files.set(entry.file, syntax);
    }
    if (entry.category === "attribute") {
      syntax.attributes.push(entry);
    } else if (isModText(entry.text)) {
      syntax.mods.push(entry);
    } else if (isUseText(entry.text)) {
      syntax.uses.push(entry);
    } else if (isItemText(entry.text)) {
      syntax.items.push(entry);
    } else {
      syntax.scoped.push(entry);
    }
  }
  return files;
}

function parseModName(text: string): string | null {
  const match =
    /^\s*(?:pub\s*(?:\([^)]*\)\s*)?)?mod\s+(?:r#)?([A-Za-z_][A-Za-z0-9_]*)/s.exec(
      text,
    );
  return match?.[1] ?? null;
}

function modHasVisibility(text: string): boolean {
  return /^\s*pub\s*(?:\([^)]*\)\s*)?mod\b/s.test(text);
}

function modIsInline(text: string): boolean {
  return /^\s*(?:pub\s*(?:\([^)]*\)\s*)?)?mod\s+(?:r#)?[A-Za-z_][A-Za-z0-9_]*\s*\{/s.test(
    text,
  );
}

function isAttributeGap(text: string): boolean {
  for (const char of text) {
    if (char === "#" || char === "[" || char === "]" || /\s/.test(char)) {
      continue;
    }
    return false;
  }
  return true;
}

function isCfgTestAttribute(text: string): boolean {
  const names = lexIdentifiers(text).map((token) =>
    normalizeIdentifier(token.text),
  );
  return names.length === 2 && names[0] === "cfg" && names[1] === "test";
}

function hasCfgTestBefore(
  modEntry: SyntaxEntry,
  attributes: readonly SyntaxEntry[],
  content: string,
): boolean {
  const sorted = [...attributes].sort(
    (left, right) => right.endByte - left.endByte,
  );
  let cursorByte = modEntry.startByte;
  for (const attribute of sorted) {
    if (attribute.endByte > cursorByte) {
      continue;
    }
    if (attribute.file !== modEntry.file) {
      continue;
    }
    const from = byteToIndex(content, attribute.endByte);
    const to = byteToIndex(content, cursorByte);
    if (!isAttributeGap(content.slice(from, to))) {
      break;
    }
    if (isCfgTestAttribute(attribute.text)) {
      return true;
    }
    cursorByte = attribute.startByte;
  }
  return false;
}

interface ItemDeclaration {
  readonly name: string;
  readonly kind: string;
  readonly exported: boolean;
}

function parseItemDeclaration(text: string): ItemDeclaration | null {
  let rest = text.trimStart();
  let exported = false;
  const visibilityParen = /^pub\s*\(\s*([^)]*?)\s*\)\s*/s.exec(rest);
  if (visibilityParen !== null) {
    exported = (visibilityParen[1] ?? "").trim() === "crate";
    rest = rest.slice(visibilityParen[0].length);
  } else {
    const visibility = /^pub\s+/s.exec(rest);
    if (visibility !== null) {
      exported = true;
      rest = rest.slice(visibility[0].length);
    }
  }
  const tokens = lexIdentifiers(rest).map((token) =>
    normalizeIdentifier(token.text),
  );
  const modifiers = new Set(["default", "async", "unsafe", "extern"]);
  const keywords = new Set([
    "fn",
    "struct",
    "enum",
    "union",
    "trait",
    "type",
    "const",
    "static",
  ]);
  let index = 0;
  while (index < tokens.length) {
    const word = tokens[index] ?? "";
    if (modifiers.has(word)) {
      index += 1;
      continue;
    }
    if (word === "const") {
      let lookahead = index + 1;
      while (
        lookahead < tokens.length &&
        modifiers.has(tokens[lookahead] ?? "")
      ) {
        lookahead += 1;
      }
      if (tokens[lookahead] === "fn") {
        index += 1;
        continue;
      }
      const name = tokens[index + 1];
      if (name !== undefined && isIdentifierStart(name)) {
        return { name, kind: "const", exported };
      }
      return null;
    }
    if (keywords.has(word)) {
      let nameIndex = index + 1;
      if (word === "static" && tokens[nameIndex] === "mut") {
        nameIndex += 1;
      }
      const name = tokens[nameIndex];
      if (name !== undefined && isIdentifierStart(name)) {
        return { name, kind: word, exported };
      }
      return null;
    }
    index += 1;
  }
  return null;
}

function resolveOwnFeaturePath(
  segments: readonly string[],
  currentModule: readonly string[],
  feature: FeatureInfo,
  cratePrefixes: ReadonlySet<string>,
): string[] | null {
  if (segments.length === 0) {
    return null;
  }
  const normalized = segments.map((segment) => normalizeIdentifier(segment));
  const first = normalized[0] ?? "";
  if (first === "self") {
    return [...currentModule, ...normalized.slice(1)];
  }
  if (first === "super") {
    const base = [...currentModule];
    let index = 0;
    while (normalized[index] === "super") {
      base.pop();
      index += 1;
    }
    return [...base, ...normalized.slice(index)];
  }
  if (first === "crate" || cratePrefixes.has(first)) {
    return normalized.slice(1);
  }
  if (first === "features") {
    return normalized;
  }
  if (
    feature.submodules.has(first) ||
    feature.exports.has(first) ||
    first === feature.name
  ) {
    return [...currentModule, ...normalized];
  }
  return null;
}

function analyzeResolvedPath(
  resolved: readonly string[],
  isUse: boolean,
  currentFeature: string | null,
  features: ReadonlyMap<string, FeatureInfo>,
  shared: boolean,
): string | null {
  if (resolved.length === 0 || resolved[0] !== "features") {
    return null;
  }
  if (shared) {
    return sharedMessage;
  }
  if (resolved.includes("*")) {
    return globMessage;
  }
  if (resolved.length === 1) {
    return null;
  }
  const name = resolved[1] ?? "";
  const feature = features.get(name);
  if (feature === undefined) {
    return featureRootMessage;
  }
  if (currentFeature === name) {
    return null;
  }
  const rest = resolved.slice(2);
  if (rest.length === 0) {
    return null;
  }
  const first = rest[0] ?? "";
  if (feature.submodules.has(first)) {
    return featureRootMessage;
  }
  if (isUse) {
    if (rest.length >= 2) {
      return featureRootMessage;
    }
    if (!feature.exports.has(first)) {
      return featureRootMessage;
    }
    return null;
  }
  if (rest.length === 1) {
    return feature.exports.has(first) ? null : featureRootMessage;
  }
  const kind = feature.exports.get(first);
  if (kind === undefined) {
    return featureRootMessage;
  }
  const allowAssociated =
    rest.length === 2 &&
    (kind === "struct" ||
      kind === "enum" ||
      kind === "union" ||
      kind === "trait" ||
      kind === "type" ||
      kind === "reexport");
  if (allowAssociated) {
    return null;
  }
  return featureRootMessage;
}

function isContainedIn(
  inner: SyntaxEntry,
  outer: { readonly startByte: number; readonly endByte: number },
): boolean {
  return outer.startByte <= inner.startByte && inner.endByte <= outer.endByte;
}

function scanIncludeMacros(content: string, file: string): BoundaryMatch[] {
  const matches: BoundaryMatch[] = [];
  for (const token of lexIdentifiers(content)) {
    if (normalizeIdentifier(token.text) !== "include") {
      continue;
    }
    const bang = nextNonWhitespace(content, token.end);
    if (content[bang] !== "!" || content[bang + 1] === "=") {
      continue;
    }
    const startByte = Buffer.byteLength(content.slice(0, token.start), "utf8");
    const endByte = startByte + Buffer.byteLength(token.text, "utf8");
    matches.push({
      file,
      ruleId: boundaryRuleId,
      startByte,
      endByte,
      line: lineOf(content, token.start),
      message: includeMessage,
    });
  }
  return matches;
}

function attributePathMatches(entry: SyntaxEntry): BoundaryMatch[] {
  const matches: BoundaryMatch[] = [];
  for (const token of lexIdentifiers(entry.text)) {
    if (normalizeIdentifier(token.text) !== "path") {
      continue;
    }
    const next = nextNonWhitespace(entry.text, token.end);
    if (entry.text[next] !== "=") {
      continue;
    }
    const startByte =
      entry.startByte +
      Buffer.byteLength(entry.text.slice(0, token.start), "utf8");
    const endByte = startByte + Buffer.byteLength(token.text, "utf8");
    matches.push({
      file: entry.file,
      ruleId: boundaryRuleId,
      startByte,
      endByte,
      line: entry.line + lineOf(entry.text, token.start),
      message: pathAttributeMessage,
    });
  }
  return matches;
}

export function scanBoundary(
  ctx: PackContext,
  files: readonly string[],
  entries: readonly SyntaxEntry[],
  cratePrefixes: ReadonlySet<string>,
): BoundaryMatch[] {
  const sourcePrefix = `${ctx.sourceRoot}/`;
  const sourceFiles = files.filter((file) => file.startsWith(sourcePrefix));
  if (sourceFiles.length === 0) {
    return [];
  }
  const sourceSet = new Set(sourceFiles);
  const sourceEntries = entries.filter((entry) => sourceSet.has(entry.file));
  const syntaxByFile = classifyEntries(sourceEntries);
  const contents = new Map<string, string>();
  for (const file of sourceFiles) {
    contents.set(file, readFileSync(join(ctx.root, file), "utf8"));
  }
  const features = new Map<string, FeatureInfo>();
  for (const file of sourceFiles) {
    const membership = featureMembership(ctx.sourceRoot, file);
    if (membership === null) {
      continue;
    }
    let feature = features.get(membership.name);
    if (feature === undefined) {
      feature = {
        name: membership.name,
        rootFiles: new Set(),
        memberFiles: new Set(),
        submodules: new Set(),
        exports: new Map(),
      };
      features.set(membership.name, feature);
    }
    feature.memberFiles.add(file);
    if (membership.root) {
      feature.rootFiles.add(file);
    }
  }
  for (const [name, feature] of features) {
    const featureDir = `${sourcePrefix}features/${name}/`;
    for (const file of feature.memberFiles) {
      if (!file.startsWith(featureDir)) {
        continue;
      }
      const relative = file.slice(featureDir.length);
      if (relative === "mod.rs" || !relative.endsWith(".rs")) {
        continue;
      }
      const first = relative.split("/")[0] ?? "";
      if (first.endsWith(".rs")) {
        feature.submodules.add(first.slice(0, -3));
      } else if (first !== "") {
        feature.submodules.add(first);
      }
    }
    for (const file of feature.memberFiles) {
      const syntax = syntaxByFile.get(file);
      if (syntax === undefined) {
        continue;
      }
      for (const modEntry of syntax.mods) {
        const modName = parseModName(modEntry.text);
        if (modName !== null) {
          feature.submodules.add(modName);
        }
      }
    }
  }
  for (const feature of features.values()) {
    for (const rootFile of feature.rootFiles) {
      const content = contents.get(rootFile) ?? "";
      const syntax = syntaxByFile.get(rootFile);
      if (syntax === undefined) {
        continue;
      }
      const currentModule = moduleSegments(ctx.sourceRoot, rootFile);
      for (const itemEntry of syntax.items) {
        const startIndex = byteToIndex(content, itemEntry.startByte);
        if (braceDepthAt(content, startIndex) !== 0) {
          continue;
        }
        const declaration = parseItemDeclaration(itemEntry.text);
        if (declaration === null || !declaration.exported) {
          continue;
        }
        feature.exports.set(declaration.name, declaration.kind);
      }
      for (const useEntry of syntax.uses) {
        if (
          braceDepthAt(content, byteToIndex(content, useEntry.startByte)) !== 0
        ) {
          continue;
        }
        const parsed = parseUseText(useEntry.text);
        if (!parsed.exported) {
          continue;
        }
        for (const leaf of parsed.leaves) {
          if (leaf.glob) {
            continue;
          }
          const resolved = resolveOwnFeaturePath(
            leaf.segments,
            currentModule,
            feature,
            cratePrefixes,
          );
          if (
            resolved === null ||
            resolved.length < 3 ||
            resolved[0] !== "features" ||
            resolved[1] !== feature.name
          ) {
            continue;
          }
          const importedName =
            leaf.alias ??
            (() => {
              const last = leaf.segments[leaf.segments.length - 1];
              return last !== undefined && last !== "self"
                ? normalizeIdentifier(last)
                : resolved[resolved.length - 1];
            })();
          if (importedName !== undefined && importedName !== "self") {
            feature.exports.set(importedName, "reexport");
          }
        }
      }
    }
  }
  const matches: BoundaryMatch[] = [];
  for (const file of sourceFiles) {
    const content = contents.get(file) ?? "";
    const syntax = syntaxByFile.get(file);
    const shared = isSharedFile(ctx.sourceRoot, file);
    const membership = featureMembership(ctx.sourceRoot, file);
    const currentFeature = membership?.name ?? null;
    for (const attribute of syntax?.attributes ?? []) {
      matches.push(...attributePathMatches(attribute));
    }
    matches.push(...scanIncludeMacros(content, file));
    if (currentFeature !== null) {
      const attributes = syntax?.attributes ?? [];
      for (const modEntry of syntax?.mods ?? []) {
        const visible = modHasVisibility(modEntry.text);
        const inline = modIsInline(modEntry.text);
        const cfgTest = hasCfgTestBefore(modEntry, attributes, content);
        if (visible || (inline && !cfgTest)) {
          matches.push({
            file,
            ruleId: boundaryRuleId,
            startByte: modEntry.startByte,
            endByte: modEntry.endByte,
            line: modEntry.line,
            message: featureModMessage,
          });
        }
      }
    }
    const aliases = new Map<string, string[]>();
    const useRanges = syntax?.uses ?? [];
    for (const useEntry of useRanges) {
      const parsed = parseUseText(useEntry.text);
      let violation: string | null = null;
      for (const leaf of parsed.leaves) {
        const resolved = resolvePath(leaf.segments, {
          moduleSegments: moduleSegments(ctx.sourceRoot, file),
          aliases,
          cratePrefixes,
        });
        const reason = analyzeResolvedPath(
          resolved ?? [],
          true,
          currentFeature,
          features,
          shared,
        );
        if (reason !== null && violation === null) {
          violation = reason;
        }
        if (resolved !== null && !leaf.glob) {
          const local = localNameForLeaf(leaf, resolved);
          if (local !== null) {
            aliases.set(local, resolved);
          }
        }
      }
      if (violation !== null) {
        matches.push({
          file,
          ruleId: boundaryRuleId,
          startByte: useEntry.startByte,
          endByte: useEntry.endByte,
          line: useEntry.line,
          message: violation,
        });
      }
    }
    const scopedEntries = [...(syntax?.scoped ?? [])];
    const maximalScoped = scopedEntries.filter(
      (entry) =>
        !useRanges.some((useEntry) => isContainedIn(entry, useEntry)) &&
        !scopedEntries.some(
          (other) =>
            other !== entry &&
            other.startByte <= entry.startByte &&
            entry.endByte <= other.endByte &&
            (other.startByte < entry.startByte ||
              other.endByte > entry.endByte),
        ),
    );
    for (const scopedEntry of maximalScoped) {
      const segments = parsePathSegments(scopedEntry.text);
      if (segments.length < 2) {
        continue;
      }
      const resolved = resolvePath(segments, {
        moduleSegments: moduleSegments(ctx.sourceRoot, file),
        aliases,
        cratePrefixes,
      });
      if (resolved === null) {
        continue;
      }
      const reason = analyzeResolvedPath(
        resolved,
        false,
        currentFeature,
        features,
        shared,
      );
      if (reason !== null) {
        matches.push({
          file,
          ruleId: boundaryRuleId,
          startByte: scopedEntry.startByte,
          endByte: scopedEntry.endByte,
          line: scopedEntry.line,
          message: reason,
        });
      }
    }
  }
  return matches;
}
