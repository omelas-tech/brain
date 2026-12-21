/**
 * The plugin itself is one file shared with Kilo, kept at
 * integrations/kilo/plugin/brain-memory.js. The npm package carries a copy,
 * made when the package is packed and removed afterwards, so there is one
 * source and the published file can never drift from it.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = path.resolve(here, "../../../kilo/plugin/brain-memory.js");
const target = path.resolve(here, "../brain-memory.js");

if (process.argv.includes("--clean")) fs.rmSync(target, { force: true });
else fs.copyFileSync(source, target);
