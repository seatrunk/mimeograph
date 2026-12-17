export interface TestEntry {
  name: string;
  each: boolean;
  startLine: number;
  endLine: number;
}

interface DiffLines {
  all: boolean;
  lines: Set<number>;
}

export interface ChangedFile {
  status: string;
  path: string;
  oldPath?: string;
}

interface AssertionResult {
  title?: string;
  fullName?: string;
  status?: string;
}

interface FileResult {
  name: string;
  status?: string;
  assertionResults?: AssertionResult[];
}

interface VitestReport {
  testResults?: FileResult[];
}

interface ProofEvaluation {
  passedOnBase: { file: string; name: string }[];
  unmeasured: { file: string; name: string }[];
  loadFailures: { file: string; count: number }[];
  matched: number;
  measuredScoped: number;
  loadFailedTests: number;
  ok: boolean;
}

interface ExemptionResult {
  status: "exempt" | "fail" | "none";
  message?: string;
}

export function exemption(labels: string[], body: string): ExemptionResult;

export function parseNameStatus(output: string): ChangedFile[];

export function productionFiles(files: ChangedFile[]): ChangedFile[];

export function shouldRunProof(files: ChangedFile[]): boolean;

export function parseHunks(output: string): Set<number>;

export function parseTests(source: string): TestEntry[];

export function isScoped(
  test: TestEntry,
  diff: DiffLines,
  status: string,
): boolean;

export function evaluate(
  results: VitestReport,
  baseDir: string,
  scopedByFile: Map<string, TestEntry[]>,
): ProofEvaluation;
