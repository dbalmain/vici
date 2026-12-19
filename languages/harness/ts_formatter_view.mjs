// Which view of a parse `corpus/trees/` froze: the syntax view or the
// formatter view. `harness/gen_trees.py` decides that from the language
// manifest, and the tree checker has to decide it the same way or its
// byte comparison is over a different artifact.
//
// The rule, from `gen_trees.main()` and `formatter_view()`:
//
// * a `highlight_only` manifest has no formatter, so its tree is the parse
//   as-is, whatever `packages/` holds;
// * any other language's package is **required** -- `package_for()` raises
//   on a missing file -- and the parse is projected exactly when the package
//   declares `source_partitions`.
//
// Treating a missing package as "highlight-only" is the mistake this module
// exists to rule out: for a language with no projection (JSON, say) the two
// views are identical, so the comparison passes and the missing input is
// never reported.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { project } from "../../lang-js/src/prose.mjs";

const HARNESS = fileURLToPath(new URL(".", import.meta.url));

// Asks `manifest.parse()` itself, because that is what `gen_trees.py` asks.
// An earlier line reader here matched `highlight_only` only as a bare key at
// column zero before a column-zero table header. TOML allows indentation,
// quoted keys and indented headers, and a multiline string can hold a line
// that looks like the key, so that reader both missed a real key and found a
// fake one. A second TOML reader can only ever approximate the first; there is
// no TOML parser in harness/node_modules, and one Python start (~60 ms) per
// checker run is cheaper than keeping two parsers in agreement. A manifest
// `manifest.py` rejects is refused here with its message, as gen_trees would.
const ASK = `
import json, pathlib, sys
sys.path.insert(0, sys.argv[1])
import manifest
try:
    m = manifest.parse(pathlib.Path(sys.argv[2]))
except manifest.ManifestError as err:
    sys.exit(str(err))
print(json.dumps(m.highlight_only))
`;

export function highlightOnly(manifestPath) {
  if (!existsSync(manifestPath)) throw new Error(`no such file ${manifestPath}`);
  const result = spawnSync("python3", ["-I", "-c", ASK, HARNESS, manifestPath], {
    encoding: "utf8",
  });
  if (result.error) throw new Error(`python3 for manifest.py: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(result.stderr.trim() || `python3 exited ${result.status} on ${manifestPath}`);
  }
  return JSON.parse(result.stdout);
}

function readOrExplain(path, what) {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") throw new Error(`${what}: no such file ${path}`);
    throw err;
  }
}

// Returns `doc => view`. Throws when the language has no manifest, or is
// formatted and has no package, because then there is no way to know what
// the frozen tree holds.
export function formatterViewFor(language, { languages, packages }) {
  const manifestPath = join(languages, `${language}.toml`);
  let highlight;
  try {
    highlight = highlightOnly(manifestPath);
  } catch (err) {
    throw new Error(`${language} manifest: ${err.message}`);
  }
  if (highlight) {
    return (doc) => doc;
  }
  const packagePath = join(packages, `${language}.json`);
  const pkg = JSON.parse(
    readOrExplain(packagePath, `${language} is formatted, so its package is required`),
  );
  return (pkg.source_partitions?.length ?? 0) > 0 ? (doc) => project(doc) : (doc) => doc;
}
