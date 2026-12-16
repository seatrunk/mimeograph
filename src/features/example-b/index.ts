import { double } from "#features/example-a";

export function describeDouble(value: number): string {
  return `result ${double(value)}`;
}
