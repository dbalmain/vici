// Where the suites find what lives outside this package: the pipeline tree
// (packages, corpus, harness fixtures) and the Rust executables they compare
// against.
import fs from "node:fs";
import path from "node:path";


const ROOT = path.join(import.meta.dirname, "..", "..");

// A relative CARGO_TARGET_DIR is taken from the repo root, where CI and the
// README run cargo; `pnpm --dir lang-js test` runs this from lang-js/.
const TARGET = path.resolve(ROOT, process.env.CARGO_TARGET_DIR || "target");

export const LANGUAGES = path.join(ROOT, "languages");

/** A `vici-lang-tools` executable; throws, naming the build, when it is missing. */
export function executable(name) {
  const file = path.join(TARGET, "release-lang", name);
  if (!fs.existsSync(file)) {
    throw new Error(`${file} is missing; run cargo build --profile release-lang -p vici-lang-tools`);
  }
  return file;
}
