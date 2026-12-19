#!/usr/bin/env node
// Which part of the repository may depend on which.
//
// The table is the one in docs/plans/merge-edit-tools.md ("Allowed imports"):
// production code only, meaning each JS package's `src/` and `package.json`
// dependencies, and each crate's path dependencies. It checks module and
// manifest edges. Tests reach further (fixture files, executables run as
// subprocesses, pages loaded in a browser), and the suites that do so are what
// exercise those edges; a scanner cannot see them.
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

/**
 * Edges from one package's source files that the table does not allow.
 * @param {string} dir package directory, repo-relative
 * @param {Record<string, string>} files repo-relative path -> source text
 * @returns {string[]}
 */
export function badImports(dir, files) {
  const allowed = new Set([dir, ...PACKAGES[dir].may]);
  const byName = Object.fromEntries(Object.entries(PACKAGES).map(([d, p]) => [p.name, d]));
  const bad = [];
  for (const [file, text] of Object.entries(files)) {
    for (const spec of specifiers(text)) {
      let target;
      if (spec.startsWith('.')) {
        target = owner(relative(ROOT, resolve(ROOT, dirname(file), spec)).split(sep).join('/'));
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

function main() {
  const problems = [];
  for (const dir of Object.keys(PACKAGES)) {
    const files = Object.fromEntries(
      walk(join(ROOT, dir, 'src'))
        .filter((path) => /\.[cm]?js$/.test(path))
        .map((path) => [relative(ROOT, path).split(sep).join('/'), readFileSync(path, 'utf8')]),
    );
    problems.push(...badImports(dir, files));
    problems.push(...badDependencies(dir, JSON.parse(readFileSync(join(ROOT, dir, 'package.json'), 'utf8'))));
  }
  for (const crate of Object.keys(CRATES)) {
    problems.push(...badCrates(crate, readFileSync(join(ROOT, 'crates', crate, 'Cargo.toml'), 'utf8')));
  }
  const found = new Set(readdirSync(join(ROOT, 'crates')));
  for (const crate of found) if (!(crate in CRATES)) problems.push(`crates/${crate}: not in the table`);
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exitCode = 1;
  else console.log(`imports: ${Object.keys(PACKAGES).length} packages and ${found.size} crates as allowed`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
