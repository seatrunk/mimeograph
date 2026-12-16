import { copyFileSync, linkSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function linkOrCopy(
  source: string,
  destination: string,
  sourceDevice: number,
  destinationDevice: number,
): void {
  mkdirSync(dirname(destination), { recursive: true });
  if (sourceDevice === destinationDevice) {
    linkSync(source, destination);
    return;
  }
  copyFileSync(source, destination);
}
