export function isGoPath(path: string): boolean {
  return path.endsWith(".go");
}

export function unquote(value: string): string {
  if (value.length >= 2) {
    const first = value.slice(0, 1);
    const last = value.slice(-1);
    if ((first === '"' || first === "`") && last === first) {
      return value.slice(1, -1);
    }
  }
  return value;
}
