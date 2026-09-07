#!/usr/bin/env node
// One release line, two registries.
//
// `vici` on crates.io and `@dbalmain/vici` on npm implement the same editing
// core against the same fixture oracle, so a version number has to mean the
// same thing on both sides: **major.minor is the release line and must match**.
// Patch is free to differ — a JavaScript-only fix should not force a crate
// release, and vice versa.
//
//   node scripts/versions.mjs                     # what is set now
//   node scripts/versions.mjs --check             # fail if the lines diverge
//   node scripts/versions.mjs --check --tag v0.2.0
//   node scripts/versions.mjs --set 0.2.0         # bump both
//   node scripts/versions.mjs --set-js 0.1.1      # patch one, still checked
//   node scripts/versions.mjs --set-crate 0.1.1
//
// `--format=github` puts `crate=`/`js=`/`line=` on stdout for $GITHUB_OUTPUT
// and moves the human-readable report to stderr.

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CRATE = `${ROOT}crates/vici/Cargo.toml`;
const PACKAGE = `${ROOT}js/package.json`;

/** The `version` of the `[package]` table — not a dependency's. */
const CRATE_VERSION = /(\[package\][^[]*?\bversion\s*=\s*")([^"]+)(")/;
/** The manifest's own version: the first one, before any dependency block. */
const PACKAGE_VERSION = /("version"\s*:\s*")([^"]+)(")/;

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/;

/**
 * @param {string} path
 * @param {RegExp} pattern
 * @returns {string}
 */
function read(path, pattern) {
  const found = pattern.exec(readFileSync(path, 'utf8'));
  if (!found) throw new Error(`${path}: no version found`);
  return found[2];
}

/**
 * @param {string} path
 * @param {RegExp} pattern
 * @param {string} version
 */
function write(path, pattern, version) {
  const before = readFileSync(path, 'utf8');
  // The guard is for a pattern that matched nothing — a manifest whose shape has
  // moved out from under it. Re-setting a version that is already correct has to
  // stay a no-op, because that is exactly what re-running a half-finished
  // release does.
  if (!pattern.test(before)) throw new Error(`${path}: no version found`);
  const after = before.replace(pattern, (_, open, _old, close) => `${open}${version}${close}`);
  if (after !== before) writeFileSync(path, after);
}

/**
 * The release line: everything a version promises about compatibility while
 * the package is pre-1.0, and the part the two implementations share.
 * @param {string} version
 * @param {string} what
 * @returns {string}
 */
function line(version, what) {
  const parts = SEMVER.exec(version);
  if (!parts) throw new Error(`${what}: ${version} is not a semantic version`);
  return `${parts[1]}.${parts[2]}`;
}

/**
 * Cargo.lock records every workspace member's version, so a bump that skips it
 * leaves `cargo publish` complaining about a dirty tree.
 */
function refreshCargoLock() {
  try {
    execFileSync('cargo', ['update', '--workspace', '--quiet'], { cwd: ROOT, stdio: 'inherit' });
  } catch {
    console.error('note: could not run `cargo update --workspace`; refresh Cargo.lock by hand');
  }
}

/**
 * package-lock.json carries the package's own version twice. `npm ci` tolerates
 * the mismatch, so nothing fails loudly — the lockfile just ships a version the
 * package has not been for two releases. `--package-lock-only` rewrites it
 * without touching node_modules.
 */
function refreshNpmLock() {
  try {
    execFileSync('npm', ['install', '--package-lock-only', '--silent'], {
      cwd: `${ROOT}js`,
      stdio: 'inherit',
    });
  } catch {
    console.error('note: could not run `npm install --package-lock-only`; refresh the lockfile by hand');
  }
}

function main() {
  const args = process.argv.slice(2);
  const flag = (name) => {
    const at = args.indexOf(name);
    return at < 0 ? undefined : args[at + 1];
  };

  const github = args.includes('--format=github');
  const say = github ? console.error : console.log;

  const set = flag('--set');
  if (set) {
    line(set, '--set');
    write(CRATE, CRATE_VERSION, set);
    write(PACKAGE, PACKAGE_VERSION, set);
    refreshCargoLock();
    refreshNpmLock();
  } else {
    const setCrate = flag('--set-crate');
    const setJs = flag('--set-js');
    if (setCrate) {
      line(setCrate, '--set-crate');
      write(CRATE, CRATE_VERSION, setCrate);
      refreshCargoLock();
    }
    if (setJs) {
      line(setJs, '--set-js');
      write(PACKAGE, PACKAGE_VERSION, setJs);
      refreshNpmLock();
    }
  }

  const crate = read(CRATE, CRATE_VERSION);
  const js = read(PACKAGE, PACKAGE_VERSION);
  say(`crate  vici              ${crate}`);
  say(`npm    @dbalmain/vici    ${js}`);

  /** @type {string[]} */
  const problems = [];
  const crateLine = line(crate, 'crates/vici/Cargo.toml');
  const jsLine = line(js, 'js/package.json');
  if (crateLine !== jsLine) {
    problems.push(
      `release lines diverge: crate is ${crateLine}.x, npm is ${jsLine}.x. ` +
        'Bump both with `node scripts/versions.mjs --set <version>`.',
    );
  }

  const tag = flag('--tag');
  if (tag !== undefined) {
    const tagged = tag.replace(/^v/, '');
    const tagLine = line(tagged, `tag ${tag}`);
    say(`tag    ${tag}`);
    if (tagLine !== crateLine) {
      problems.push(`tag ${tag} is not on release line ${crateLine}.x`);
    } else if (tagged !== crate && tagged !== js) {
      // Catches the typo that the release-line check cannot: a tag whose patch
      // number is nobody's, so the pipeline would publish something unnamed.
      problems.push(`tag ${tag} matches neither the crate (${crate}) nor the package (${js})`);
    }
  }

  if (args.includes('--check') && problems.length > 0) {
    for (const problem of problems) console.error(`error: ${problem}`);
    process.exitCode = 1;
    return;
  }
  for (const problem of problems) console.error(`warning: ${problem}`);

  if (github) {
    console.log(`crate=${crate}`);
    console.log(`js=${js}`);
    console.log(`line=${crateLine}`);
  }
}

main();
