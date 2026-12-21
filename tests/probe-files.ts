import { copyFileSync, linkSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

function isCrossDevice(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EXDEV";
}

export function linkOrCopy(
  source: string,
  destination: string,
  sourceDevice: number,
  destinationDevice: number,
  link: (source: string, destination: string) => void = linkSync,
): void {
  mkdirSync(dirname(destination), { recursive: true });
  if (sourceDevice === destinationDevice) {
    try {
      link(source, destination);
      return;
    } catch (error) {
      if (!isCrossDevice(error)) {
        throw error;
      }
    }
  }
  copyFileSync(source, destination);
}
