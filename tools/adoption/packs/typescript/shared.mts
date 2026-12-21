export function isScriptPath(path: string): boolean {
  return /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(path);
}

export function unquote(text: string): string {
  if (text.length < 2) {
    return "";
  }
  const first = text.slice(0, 1);
  const last = text.slice(-1);
  if ((first === '"' || first === "'" || first === "`") && last === first) {
    return text.slice(1, -1);
  }
  return text;
}
