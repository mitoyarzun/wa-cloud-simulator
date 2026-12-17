// The folder of the package. The compiled files are in dist/, and the pages and package.json are above it.

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

function find(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, "package.json")) && existsSync(join(dir, "pages"))) return dir;
    dir = dirname(dir);
  }
  throw new Error("wa-cloud-simulator cannot find the folder of its package.");
}

/** The folder that has package.json, pages/ and dist/. */
export const ROOT = find();
