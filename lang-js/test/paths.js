// Where the suites find what lives outside this package: the pipeline tree
// (packages, corpus, harness fixtures) and the Rust executables they compare
// against.
import fs from "node:fs";
import path from "node:path";

export const LANGUAGES = path.join(import.meta.dirname, "..", "..", "languages");

// A relative CARGO_TARGET_DIR is relative to the working directory, as it is
// for cargo, so build and test from the same directory.
const TARGET = path.resolve(process.env.CARGO_TARGET_DIR || path.join(import.meta.dirname, "..", "..", "target"));

/** A `vici-lang-tools` executable; throws, naming the build, when it is missing. */
export function executable(name) {
  const file = path.join(TARGET, "release-lang", name);
  if (!fs.existsSync(file)) {
    throw new Error(`${file} is missing; run cargo build --profile release-lang -p vici-lang-tools`);
  }
  return file;
}
