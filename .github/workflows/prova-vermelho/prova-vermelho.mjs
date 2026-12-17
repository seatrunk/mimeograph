import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.cwd();

function run(args, options = {}) {
  const result = spawnSync("git", args, {
    cwd: options.cwd ?? root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed: ${result.stderr || result.stdout}`,
    );
  }
  return result.stdout;
}

function gitShow(sha, path) {
  return run(["show", `${sha}:${path}`]);
}

function parseArgs() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath) {
    throw new Error("missing GITHUB_EVENT_PATH");
  }
  const event = JSON.parse(readFileSync(eventPath, "utf8"));
  const pr = event.pull_request;
  if (!pr) {
    throw new Error("missing pull_request payload");
  }
  return {
    baseRef: pr.base.ref,
    headSha: process.env.HEAD_SHA || pr.head.sha,
    labels: (pr.labels ?? []).map((label) => label.name),
    body: pr.body ?? "",
  };
}

export function exemption(labels, body) {
  const hasLabel = labels.includes("sem-vermelho");
  const lines = body.split(/\r?\n/);
  const line = lines.find((entry) => entry.startsWith("Sem vermelho:"));
  const reason = line ? line.slice("Sem vermelho:".length).trim() : "";
  if (hasLabel && reason.length > 0) {
    return { status: "exempt" };
  }
  if (hasLabel) {
    return {
      status: "fail",
      message:
        "Label sem-vermelho requires a PR body line: Sem vermelho: <reason>",
    };
  }
  return { status: "none" };
}

export function parseNameStatus(output) {
  const files = [];
  for (const line of output.split("\n")) {
    if (!line.trim()) {
      continue;
    }
    const parts = line.split("\t");
    const status = parts[0][0];
    if (status === "R" || status === "C") {
      files.push({ status, path: parts[2], oldPath: parts[1] });
    } else {
      files.push({ status, path: parts[1] });
    }
  }
  return files;
}

function changedFiles(base, head) {
  const output = run([
    "diff",
    "--name-status",
    "--find-renames",
    base,
    head,
    "--",
  ]);
  return parseNameStatus(output);
}

function isProductionPath(path) {
  return (
    path.startsWith("tools/") ||
    path.startsWith("rules/") ||
    path.startsWith("src/")
  );
}

export function productionFiles(files) {
  return files.filter(
    (file) =>
      isProductionPath(file.path) ||
      (file.oldPath !== undefined && isProductionPath(file.oldPath)),
  );
}

export function shouldRunProof(files) {
  return productionFiles(files).length > 0;
}

export function parseHunks(output) {
  const lines = new Set();
  for (const line of output.split("\n")) {
    if (!line.startsWith("@@ ")) {
      continue;
    }
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!match) {
      continue;
    }
    const oldCount = match[2] === undefined ? 1 : Number(match[2]);
    const newStart = Number(match[3]);
    const newCount = match[4] === undefined ? 1 : Number(match[4]);
    if (newCount > 0) {
      for (let i = newStart; i < newStart + newCount; i += 1) {
        lines.add(i);
      }
    } else if (oldCount > 0 && newStart >= 1) {
      lines.add(newStart);
    }
  }
  return lines;
}

function parseDiffLines(base, head, path, status) {
  if (status === "A") {
    return { all: true, lines: new Set() };
  }
  const output = run(["diff", "--unified=0", base, head, "--", path]);
  return { all: false, lines: parseHunks(output) };
}

function tokenize(source) {
  const tokens = [];
  let index = 0;
  let line = 1;
  let previous = null;
  const push = (type, value, tokenLine) => {
    const token = { type, value, line: tokenLine };
    tokens.push(token);
    previous = token;
  };
  const regexStarts = new Set([
    "null",
    "(",
    ",",
    "=",
    ":",
    "[",
    "!",
    "&",
    "|",
    "?",
    "{",
    "}",
    ";",
    "+",
    "-",
    "*",
    "%",
    "<",
    ">",
    "~",
    "^",
    "return",
    "typeof",
    "case",
    "in",
    "of",
    "=>",
  ]);
  while (index < source.length) {
    const char = source[index];
    if (char === "\n") {
      line += 1;
      index += 1;
      continue;
    }
    if (char === " " || char === "\t" || char === "\r") {
      index += 1;
      continue;
    }
    if (char === "/" && source[index + 1] === "/") {
      index += 2;
      while (index < source.length && source[index] !== "\n") {
        index += 1;
      }
      continue;
    }
    if (char === "/" && source[index + 1] === "*") {
      index += 2;
      while (
        index < source.length &&
        !(source[index] === "*" && source[index + 1] === "/")
      ) {
        if (source[index] === "\n") {
          line += 1;
        }
        index += 1;
      }
      index += 2;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      const quote = char;
      let cursor = index + 1;
      let value = "";
      const startLine = line;
      while (cursor < source.length) {
        const current = source[cursor];
        if (current === "\\") {
          const next = source[cursor + 1] ?? "";
          if (next === "\n") {
            line += 1;
          } else if (next === "n") {
            value += "\n";
          } else if (next === "t") {
            value += "\t";
          } else if (next === "r") {
            value += "\r";
          } else {
            value += next;
          }
          cursor += 2;
          continue;
        }
        if (current === "\n") {
          line += 1;
          value += current;
          cursor += 1;
          continue;
        }
        if (current === quote) {
          cursor += 1;
          break;
        }
        value += current;
        cursor += 1;
      }
      push("string", value, startLine);
      index = cursor;
      continue;
    }
    if (/[A-Za-z_$]/.test(char)) {
      let cursor = index + 1;
      while (cursor < source.length && /[\w$]/.test(source[cursor])) {
        cursor += 1;
      }
      push("identifier", source.slice(index, cursor), line);
      index = cursor;
      continue;
    }
    if (/[0-9]/.test(char)) {
      let cursor = index + 1;
      while (cursor < source.length && /[\w.]/.test(source[cursor])) {
        cursor += 1;
      }
      push("number", source.slice(index, cursor), line);
      index = cursor;
      continue;
    }
    if (
      char === "/" &&
      (!previous || regexStarts.has(previous.value) || previous.value === "=")
    ) {
      let cursor = index + 1;
      let inClass = false;
      const startLine = line;
      while (cursor < source.length) {
        const current = source[cursor];
        if (current === "\\") {
          cursor += 2;
          continue;
        }
        if (current === "\n") {
          line += 1;
          cursor += 1;
          continue;
        }
        if (current === "[") {
          inClass = true;
          cursor += 1;
          continue;
        }
        if (current === "]") {
          inClass = false;
          cursor += 1;
          continue;
        }
        if (current === "/" && !inClass) {
          cursor += 1;
          break;
        }
        cursor += 1;
      }
      while (cursor < source.length && /[a-z]/i.test(source[cursor])) {
        cursor += 1;
      }
      push("regex", "", startLine);
      index = cursor;
      continue;
    }
    push("punctuation", char, line);
    index += 1;
  }
  return tokens;
}

function matchingParen(tokens, openIndex) {
  let depth = 0;
  for (let index = openIndex; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type === "punctuation" && token.value === "(") {
      depth += 1;
    } else if (token.type === "punctuation" && token.value === ")") {
      depth -= 1;
      if (depth === 0) {
        return index;
      }
    }
  }
  return tokens.length - 1;
}

export function parseTests(source) {
  const tokens = tokenize(source);
  const tests = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (
      token.type !== "identifier" ||
      (token.value !== "it" && token.value !== "test")
    ) {
      continue;
    }
    const previous = tokens[index - 1];
    if (previous && previous.value === ".") {
      continue;
    }
    let cursor = index + 1;
    const chain = [];
    while (
      tokens[cursor] &&
      tokens[cursor].value === "." &&
      tokens[cursor + 1] &&
      tokens[cursor + 1].type === "identifier"
    ) {
      chain.push(tokens[cursor + 1].value);
      cursor += 2;
    }
    if (!tokens[cursor] || tokens[cursor].value !== "(") {
      continue;
    }
    const firstOpen = cursor;
    const firstClose = matchingParen(tokens, firstOpen);
    const each = chain.includes("each");
    let actualOpen = firstOpen;
    let actualClose = firstClose;
    if (
      each &&
      tokens[firstClose + 1] &&
      tokens[firstClose + 1].value === "("
    ) {
      actualOpen = firstClose + 1;
      actualClose = matchingParen(tokens, actualOpen);
    }
    const titleToken = tokens[actualOpen + 1];
    if (!titleToken || titleToken.type !== "string") {
      index = actualClose;
      continue;
    }
    tests.push({
      name: titleToken.value,
      each,
      startLine: token.line,
      endLine: tokens[actualClose].line,
    });
    index = actualClose;
  }
  return tests;
}

export function isScoped(test, diff, status) {
  if (diff.all || status === "A") {
    return true;
  }
  for (const line of diff.lines) {
    if (line >= test.startLine && line <= test.endLine) {
      return true;
    }
  }
  return false;
}

function eachPattern(name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped.replace(/%[sdifjoOp#]/g, ".*")}$`);
}

function normalizePath(baseDir, path) {
  return relative(baseDir, resolve(baseDir, path)).split(sep).join("/");
}

export function evaluate(results, baseDir, scopedByFile) {
  const byFile = new Map();
  for (const fileResult of results.testResults ?? []) {
    byFile.set(normalizePath(baseDir, fileResult.name), fileResult);
  }
  const passedOnBase = [];
  const unmeasured = [];
  const loadFailures = [];
  let matched = 0;
  let measuredScoped = 0;
  let loadFailedTests = 0;
  for (const [file, tests] of scopedByFile) {
    const fileResult = byFile.get(file);
    if (!fileResult) {
      for (const test of tests) {
        unmeasured.push({ file, name: test.name });
      }
      continue;
    }
    const assertions = fileResult.assertionResults ?? [];
    if (assertions.length === 0) {
      if (fileResult.status === "failed") {
        loadFailures.push({ file, count: tests.length });
        loadFailedTests += tests.length;
      } else {
        for (const test of tests) {
          unmeasured.push({ file, name: test.name });
        }
      }
      continue;
    }
    for (const test of tests) {
      let matchedAssertions;
      if (test.each) {
        const pattern = eachPattern(test.name);
        matchedAssertions = assertions.filter((assertion) =>
          pattern.test(assertion.title),
        );
      } else {
        matchedAssertions = assertions.filter(
          (assertion) =>
            assertion.title === test.name ||
            assertion.fullName === test.name ||
            (assertion.fullName ?? "").endsWith(` ${test.name}`),
        );
      }
      if (matchedAssertions.length === 0) {
        unmeasured.push({ file, name: test.name });
        continue;
      }
      measuredScoped += 1;
      matched += matchedAssertions.length;
      for (const assertion of matchedAssertions) {
        if (assertion.status === "passed") {
          passedOnBase.push({
            file,
            name: assertion.fullName || assertion.title || test.name,
          });
        }
      }
    }
  }
  return {
    passedOnBase,
    unmeasured,
    loadFailures,
    matched,
    measuredScoped,
    loadFailedTests,
    ok: passedOnBase.length === 0 && unmeasured.length === 0,
  };
}

async function main() {
  const { baseRef, headSha, labels, body } = parseArgs();
  run([
    "fetch",
    "--no-tags",
    "origin",
    `refs/heads/${baseRef}:refs/remotes/origin/${baseRef}`,
  ]);
  const base = run(["merge-base", `origin/${baseRef}`, headSha]).trim();
  const files = changedFiles(base, headSha);
  if (!shouldRunProof(files)) {
    console.log("No production changes; proof skipped.");
    return;
  }
  const exempt = exemption(labels, body);
  if (exempt.status === "exempt") {
    console.log("Exemption accepted via sem-vermelho label and body line.");
    return;
  }
  if (exempt.status === "fail") {
    console.log(exempt.message);
    process.exitCode = 1;
    return;
  }
  const testFiles = files.filter(
    (file) => /^tests\/.*\.test\.ts$/.test(file.path) && file.status !== "D",
  );
  const scopedByFile = new Map();
  for (const file of testFiles) {
    const source = gitShow(headSha, file.path);
    const diff = parseDiffLines(base, headSha, file.path, file.status);
    const scoped = parseTests(source).filter((test) =>
      isScoped(test, diff, file.status),
    );
    if (scoped.length > 0) {
      scopedByFile.set(file.path, scoped);
    }
  }
  if (scopedByFile.size === 0) {
    console.log("No changed or new tests; proof passed.");
    return;
  }
  const changedTests = files.filter((file) => file.path.startsWith("tests/"));
  const workRoot = mkdtempSync(join(tmpdir(), "prova-vermelho-"));
  const baseDir = join(workRoot, "base");
  try {
    run(["worktree", "add", "--detach", baseDir, base]);
    for (const file of changedTests) {
      const destination = join(baseDir, file.path);
      if (file.status === "D") {
        rmSync(destination, { force: true });
        continue;
      }
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, gitShow(headSha, file.path));
    }
    symlinkSync(
      join(root, "node_modules"),
      join(baseDir, "node_modules"),
      "dir",
    );
    const reportPath = join(workRoot, "vitest.json");
    const vitest = join(root, "node_modules/.bin/vitest");
    const runResult = spawnSync(
      vitest,
      [
        "run",
        "--reporter=json",
        `--outputFile=${reportPath}`,
        "--maxWorkers=4",
        "--maxConcurrency=16",
        ...[...scopedByFile.keys()].sort(),
      ],
      {
        cwd: baseDir,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, CI: "true" },
      },
    );
    if (!existsSync(reportPath)) {
      throw new Error(
        `vitest produced no report: ${runResult.stderr || runResult.stdout}`,
      );
    }
    const report = JSON.parse(readFileSync(reportPath, "utf8"));
    const result = evaluate(report, baseDir, scopedByFile);
    const total = [...scopedByFile.values()].reduce(
      (sum, tests) => sum + tests.length,
      0,
    );
    console.log(`Scoped tests: ${total} across ${scopedByFile.size} file(s).`);
    console.log(
      `Matched scoped tests on base: ${result.measuredScoped}/${total}; matched assertions: ${result.matched}.`,
    );
    for (const failure of result.loadFailures) {
      console.log(
        `Base load failure counts all scoped tests as failing: ${failure.file} (${failure.count} test(s)).`,
      );
    }
    let failed = false;
    if (result.unmeasured.length > 0) {
      console.log("Scoped tests without a matching assertion on the base:");
      for (const entry of result.unmeasured) {
        console.log(`- ${entry.file} :: ${entry.name}`);
      }
      failed = true;
    }
    if (result.passedOnBase.length > 0) {
      console.log("Tests that passed on the base:");
      for (const entry of result.passedOnBase) {
        console.log(`- ${entry.file} :: ${entry.name}`);
      }
      failed = true;
    }
    if (failed) {
      process.exitCode = 1;
      return;
    }
    console.log("Every scoped test fails on the base.");
  } finally {
    if (existsSync(baseDir)) {
      spawnSync("git", ["worktree", "remove", "--force", baseDir], {
        cwd: root,
        encoding: "utf8",
      });
    }
    rmSync(workRoot, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  await main();
}
