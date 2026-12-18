import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { add, type Counts } from "../../core/baseline.mts";
import type { PackContext } from "../../core/pack.mts";

interface BoundaryResult {
  counts: Counts;
  diagnostics: string[];
  links: string[];
}

interface Links {
  links: string[];
}

function walkLinks(cwd: string, sourceRoot: string): Links {
  const links: string[] = [];
  const root = join(cwd, sourceRoot);
  const rootInfo = lstatSync(root, { throwIfNoEntry: false });
  if (rootInfo === undefined) {
    return { links };
  }
  if (rootInfo.isSymbolicLink()) {
    links.push(sourceRoot);
    return { links };
  }
  if (!rootInfo.isDirectory()) {
    return { links };
  }
  const visit = (dir: string): void => {
    for (const entry of readdirSync(join(cwd, dir), { withFileTypes: true })) {
      const relativePath = `${dir}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        links.push(relativePath);
        continue;
      }
      const info = lstatSync(join(cwd, relativePath), {
        throwIfNoEntry: false,
      });
      if (info === undefined) {
        continue;
      }
      if (info.isDirectory()) {
        if (entry.name === ".git") {
          continue;
        }
        visit(relativePath);
      }
    }
  };
  visit(sourceRoot);
  return { links: links.sort() };
}

function adoptionLinks(
  cwd: string,
  sourceRoot: string,
  paths: string[],
): Links {
  const links: string[] = [];
  const prefix = `${sourceRoot}/`;
  for (const path of paths) {
    if (path !== sourceRoot && !path.startsWith(prefix)) {
      continue;
    }
    const info = lstatSync(join(cwd, path), { throwIfNoEntry: false });
    if (info !== undefined && info.isSymbolicLink()) {
      links.push(path);
    }
  }
  return { links: links.sort() };
}

export function scanBoundary(ctx: PackContext): BoundaryResult {
  const entries =
    ctx.mode === "strict" || ctx.paths === null
      ? walkLinks(ctx.root, ctx.sourceRoot)
      : adoptionLinks(ctx.root, ctx.sourceRoot, ctx.paths);
  const counts: Counts = new Map();
  const diagnostics: string[] = [];
  const sourcePath = `${ctx.sourceRoot}/`;
  for (const file of entries.links) {
    add(counts, file, "py-symlink-in-src");
    diagnostics.push(
      `${file}: py-symlink-in-src: symbolic links are not allowed inside ${sourcePath}. Move the real file into ${sourcePath} and import it with a normal path.`,
    );
  }
  diagnostics.sort();
  return { counts, diagnostics, links: entries.links };
}
