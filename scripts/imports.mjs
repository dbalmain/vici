#!/usr/bin/env node
// Which part of the repository may depend on which.
//
// The tables are the ones in docs/plans/merge-edit-tools.md ("Allowed
// imports"). Production code is each JS package's `src/` and `package.json`
// dependencies, and each crate's path dependencies. A package's `test/` may
// import what its `src/` may, plus the integration edges in TEST_EDGES. This
// checks module and manifest edges only: tests also read fixture files and
// run executables, and the suites that do so are what exercise those edges.
//
//   node scripts/imports.mjs        # exit 1 and list each edge not allowed

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** JS packages: directory, npm name, and the packages it may import. */
export const PACKAGES = {
  js: { name: '@dbalmain/vici', may: [] },
  'lang-js': { name: '@dbalmain/vici-lang', may: [] },
  'editor-js': { name: '@dbalmain/vici-editor', may: ['js'] },
  'markdown-js': { name: '@dbalmain/vici-markdown', may: ['editor-js', 'lang-js'] },
};

/**
 * What a package's tests may import beyond what its `src/` may: other
 * packages, single files elsewhere in the repository, and, for a suite that
 * runs code inside a page, the page whose URL that code's relative imports
 * resolve against.
 * @type {Record<string, {packages?: string[], paths?: string[], pages?: Record<string, string>}>}
 */
export const TEST_EDGES = {
  'editor-js': {
    // The browser fixture mounts the markdown editor and points the language
    // adapter at the generated data.
    packages: ['markdown-js', 'lang-js'],
    // The Node and browser suites both drive the toy language server.
    paths: ['languages/web/js/lsp-demo-worker.js'],
    pages: { 'editor-js/test/editor.browser.test.mjs': 'editor-js/test/fixtures/' },
  },
};

/** Crates: directory under crates/, and the crates it may depend on by path. */
export const CRATES = {
  vici: [],
  'vici-harness': ['vici'],
  'vici-oracle': ['vici'],
  'vici-lang': [],
  'vici-lang-tools': ['vici-lang'],
};

const SPECIFIER = [
  /\b(?:import|export)\s[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g,
  /\bimport\s*['"]([^'"]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
];

/**
 * Every literal module specifier in a source text. Comments are not stripped:
 * a specifier quoted in a comment is reported, which errs towards a false
 * alarm rather than a missed edge.
 * @param {string} text
 * @returns {string[]}
 */
export function specifiers(text) {
  return SPECIFIER.flatMap((pattern) => [...text.matchAll(pattern)].map((m) => m[1]));
}

/**
 * The package directory that owns a repo-relative path, or undefined.
 * @param {string} path
 */
function owner(path) {
  const top = path.split('/')[0];
  if (top in PACKAGES) return top;
  return path.startsWith('languages/') ? 'languages' : undefined;
}

/** @param {string} from repo-relative directory @param {string} spec */
function repoPath(from, spec) {
  return relative(ROOT, resolve(ROOT, from, spec)).split(sep).join('/');
}

/**
 * Edges from one package's files that the table does not allow.
 * @param {string} dir package directory, repo-relative
 * @param {Record<string, string>} files repo-relative path -> source text
 * @param {{packages?: string[], paths?: string[], pages?: Record<string, string>}} [extra]
 *   what tests may import besides; see TEST_EDGES
 * @returns {string[]}
 */
export function badImports(dir, files, extra = {}) {
  const allowed = new Set([dir, ...PACKAGES[dir].may, ...(extra.packages ?? [])]);
  const paths = new Set(extra.paths ?? []);
  const byName = Object.fromEntries(Object.entries(PACKAGES).map(([d, p]) => [p.name, d]));
  const bad = [];
  for (const [file, text] of Object.entries(files)) {
    for (const spec of specifiers(text)) {
      let target;
      if (spec.startsWith('.')) {
        let path = repoPath(dirname(file), spec);
        const page = extra.pages?.[file];
        // Code run inside the page: a path no package owns from the file's own
        // directory is that code's, relative to the page.
        if (owner(path) === undefined && page !== undefined) path = repoPath(page, spec);
        if (paths.has(path)) continue;
        target = owner(path);
        if (target === undefined) target = `outside the packages (${spec})`;
      } else {
        const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
        target = byName[name];
      }
      if (target !== undefined && !allowed.has(target)) bad.push(`${file}: imports ${spec} (${target})`);
    }
  }
  return bad;
}

/**
 * Dependencies in one package.json on repository packages the table does not
 * allow.
 * @param {string} dir
 * @param {{dependencies?: object, peerDependencies?: object, optionalDependencies?: object}} manifest
 */
export function badDependencies(dir, manifest) {
  const allowed = new Set(PACKAGES[dir].may.map((d) => PACKAGES[d].name));
  const names = Object.values(PACKAGES).map((p) => p.name);
  return ['dependencies', 'peerDependencies', 'optionalDependencies'].flatMap((field) =>
    Object.keys(manifest[field] ?? {})
      .filter((name) => names.includes(name) && !allowed.has(name))
      .map((name) => `${dir}/package.json: ${field} has ${name}`),
  );
}

/**
 * Path dependencies in one Cargo.toml that the table does not allow.
 * @param {string} crate
 * @param {string} toml
 */
export function badCrates(crate, toml) {
  const bad = [];
  for (const m of toml.matchAll(/^\s*([A-Za-z0-9_-]+)\s*=\s*\{[^}]*\bpath\s*=\s*"([^"]+)"/gm)) {
    const target = m[2].split('/').filter(Boolean).pop();
    if (!CRATES[crate].includes(target)) bad.push(`crates/${crate}/Cargo.toml: depends on ${m[1]} at ${m[2]}`);
  }
  return bad;
}

/** @param {string} dir absolute */
function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

/** Repo-relative path -> text, for the scanned files under one directory. */
function sources(dir, pattern) {
  return Object.fromEntries(
    walk(join(ROOT, dir))
      .filter((path) => pattern.test(path))
      .map((path) => [relative(ROOT, path).split(sep).join('/'), readFileSync(path, 'utf8')]),
  );
}

function main() {
  const problems = [];
  let tests = 0;
  for (const dir of Object.keys(PACKAGES)) {
    problems.push(...badImports(dir, sources(join(dir, 'src'), /\.[cm]?js$/)));
    // Module scripts in a test page, and type tests, import too.
    const testFiles = sources(join(dir, 'test'), /\.([cm]?js|ts|html)$/);
    tests += Object.keys(testFiles).length;
    problems.push(...badImports(dir, testFiles, TEST_EDGES[dir]));
    problems.push(...badDependencies(dir, JSON.parse(readFileSync(join(ROOT, dir, 'package.json'), 'utf8'))));
  }
  for (const crate of Object.keys(CRATES)) {
    problems.push(...badCrates(crate, readFileSync(join(ROOT, 'crates', crate, 'Cargo.toml'), 'utf8')));
  }
  const found = new Set(readdirSync(join(ROOT, 'crates')));
  for (const crate of found) if (!(crate in CRATES)) problems.push(`crates/${crate}: not in the table`);
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exitCode = 1;
  else console.log(`imports: ${Object.keys(PACKAGES).length} packages (${tests} test files) and ${found.size} crates as allowed`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
