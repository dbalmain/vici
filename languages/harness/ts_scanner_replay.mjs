#!/usr/bin/env node
// Replay recorded scanner calls through the VM, for any language.
//
//     ./harness/ts_scanner_replay.mjs <language> [more languages...]
//     ./harness/ts_scanner_replay.mjs --all
//     ./harness/ts_scanner_replay.mjs --traces DIR <language>...
//
// `--traces DIR` reads `DIR/<language>/*.jsonl` in place of the committed
// traces, for a recording made with `ts_scanner_record.py --out DIR`. Every
// input the recorder lists for a ported language needs a trace, in either.
//
// The oracle is not "the tree matches". It is: for every invocation the real C
// scanner received, the VM makes the *same lexer calls in the same order* and
// returns the same verdict -- and serializes the same bytes. That is strictly
// stronger than tree comparison, which only sees the calls surviving into the
// tree shape, and it is what tells a port that is right from a port that is
// merely right on this corpus. `get_column` is recorded as `C<pos>=<col>;`
// (haskell is the language that uses it).
//
// Traces come from `harness/ts_scanner_record.py` and are committed under
// `corpus/scanner-traces/`, so this needs no compiler and no network. The
// program is decoded from the packed `.svm` rather than built from its source,
// because the Rust replay reads those same bytes: "one artifact, two runtimes"
// is only tested if the encoder sits on both paths.
//
// ## State is checked by correspondence, not by bytes
//
// The recorded bytes are *upstream's* serialization format. The VM has its own
// -- persistent registers by index, then persistent stacks -- so for a scanner
// that carries state the two differ by construction, and comparing them
// directly would fail a correct port. For a stateless program the comparison
// is still worth making literally, because there the right answer is "no bytes
// at all" in either format; the state count is printed so a scanner that
// silently starts carrying state stops being invisible.
//
// For a stateful program the check becomes a **bijection**, which is the
// property that actually matters: every time upstream serialized the same
// bytes we must have serialized the same bytes, and vice versa. A port that
// forgot to push something would collapse two upstream states onto one of
// ours; a port that carried junk would split one of theirs across two of ours.
// Both are caught, and neither requires the two formats to agree. Replay then
// restores state through that mapping, so a `deserialize` of bytes upstream
// never emitted is itself a failure rather than a silent reset.
//
// Empty state is the one special case: upstream writes it as a length-0 buffer
// *and* as an all-zeros header, so it is not a single key. A length-0
// deserialize is a reset in every scanner (upstream's own deserialize returns
// early on it), which is what the VM does too.
//
// The formats being free to differ is survivable rather than fatal, and that
// was measured. tree-sitter truncates serialized state at 1024 bytes, and
// python, yaml, xml and html all behave differently once truncated -- so a VM
// format that packs state differently truncates at a different point. But
// across every recorded trace, the **largest serialized state any scanner
// reaches is 92 bytes** (haskell); every other language stays at or below 35,
// and five are stateless. Worst-case headroom to the limit is 11x.
//
// So on this corpus the formats cannot diverge, and the VM is free to use its
// own. That is a fact about the corpus rather than a guarantee: a file nesting
// a few hundred tags deep would reach the limit, and xml and html carry that
// as a known bound rather than a silent assumption.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ScannerVM } from '../../lang-js/src/ts_scanner_vm.mjs';
import { decode } from '../../lang-js/src/ts_scanner_pack.mjs';
import { ByteLexer } from '../spike/scanner-vm/lexer.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
let TRACES = path.join(ROOT, 'corpus', 'scanner-traces');
const SCANNERS = path.join(HERE, 'scanners');

const manifestRun = spawnSync(
  'python3', [path.join(HERE, 'ts_secondaries.py')], { encoding: 'utf8' },
);
if (manifestRun.status !== 0) {
  throw new Error(`cannot read grammar declarations: ${manifestRun.stderr.trim()}`);
}
const grammarConfig = JSON.parse(manifestRun.stdout).grammars;

// The inputs each grammar's recording must cover, from the recorder itself. A
// trace missing for one of them is a mismatch: the replay used to walk only
// the traces it found, so an absent directory or file passed as a clean run.
// `TS_SCANNER_SOURCES` names a file holding that listing instead, so a test
// can present the input set a partial checkout would.
function listSources() {
  if (process.env.TS_SCANNER_SOURCES) {
    return fs.readFileSync(process.env.TS_SCANNER_SOURCES, 'utf8');
  }
  const run = spawnSync(
    'python3', [path.join(HERE, 'ts_scanner_record.py'), '--sources'], { encoding: 'utf8' },
  );
  if (run.status !== 0) throw new Error(`cannot list recorder inputs: ${run.stderr.trim()}`);
  return run.stdout;
}
const expectedStems = JSON.parse(listSources());

// The recorder writes the valid-symbols vector as a bit string; yaml has 113
// external tokens and an array of ints per call outweighs the file it came
// from.
const bits = (s) => Array.from(s, (c) => c === '1');

const hex = (bytes) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

const unhex = (s) => Uint8Array.from(s.match(/../g) ?? [], (h) => parseInt(h, 16));

function sourceFor(grammar, language, stem) {
  // `gen_trees.py` refuses two corpus files that share a stem, so the glob is
  // unambiguous by construction. The recorder enforces the same rule across
  // scanner-specific adversarial fixtures and the language corpus.
  const dirs = [
    path.join(ROOT, 'corpus', 'src', language),
    path.join(HERE, 'fixtures', 'scanner', grammar),
  ];
  const found = dirs.flatMap((dir) =>
    fs.existsSync(dir)
      ? fs.readdirSync(dir)
        .filter((n) => n.slice(0, n.lastIndexOf('.')) === stem)
        .map((n) => path.join(dir, n))
      : [],
  );
  if (found.length !== 1) {
    throw new Error(`${language}/${stem}: ${found.length} source files match`);
  }
  return fs.readFileSync(found[0]);
}

// `ts_scanner_record.py` ends every trace with
// `{"op":"end","source_sha256":...,"events":N}` once the recorder has exited
// cleanly. Without it, an empty or truncated trace -- an interrupted
// recording, or a file created by hand -- replays as a file with nothing to
// check, and adds nothing to the floors. Some inputs genuinely never call
// the scanner; their traces are the end record alone. The hash catches a
// source edited after it was recorded.
function traceEndProblem(lines, src) {
  const end = lines.length ? JSON.parse(lines[lines.length - 1]) : null;
  if (end?.op !== 'end') {
    return 'trace has no end record (an interrupted or hand-made recording); re-record it';
  }
  if (end.events !== lines.length - 1) {
    return `end record counts ${end.events} events, the trace holds ${lines.length - 1}`;
  }
  const sha = createHash('sha256').update(src).digest('hex');
  if (end.source_sha256 !== sha) {
    return 'source changed since it was recorded; re-record it';
  }
  return null;
}

function replay(language) {
  const svm = path.join(SCANNERS, `${language}.svm`);
  if (!fs.existsSync(svm)) return { language, skipped: 'no port yet' };
  const traceDir = path.join(TRACES, language);

  const program = decode(new Uint8Array(fs.readFileSync(svm)));
  const vm = new ScannerVM(program);
  const stateful =
    program.regPersist !== 0 || (program.stacks || []).some((s) => s && s.persist);
  let files = 0, calls = 0, bad = 0, states = 0;
  const shown = [];
  const traces = fs.existsSync(traceDir)
    ? fs.readdirSync(traceDir).filter((n) => n.endsWith('.jsonl')).sort()
    : [];
  const recorded = new Set(traces.map((n) => path.basename(n, '.jsonl')));
  const expected = expectedStems[language] ?? [];
  if (expected.length === 0) {
    // As the recorder refuses: a port with no inputs exercises nothing.
    bad++;
    shown.push(`${language}: the recorder lists no inputs, so nothing exercises the port`);
  }
  for (const stem of expected) {
    if (!recorded.has(stem)) {
      bad++;
      if (shown.length < 10) shown.push(`${stem}: no trace in ${traceDir}`);
    }
  }

  for (const name of traces) {
    const stem = path.basename(name, '.jsonl');
    const sourceLanguage = grammarConfig[language]?.source_language;
    if (sourceLanguage === undefined) {
      throw new Error(`${language}: no manifest grammar declaration`);
    }
    const src = sourceFor(language, sourceLanguage, stem);
    files++;
    // Scanner state is per-parse, and the trace is one parse: reset once per
    // file, then let serialize/deserialize drive it exactly as recorded.
    vm.reset();
    // The two halves of the state bijection, rebuilt per file: one parse is one
    // scanner lifetime, so nothing should carry across.
    const oursFor = new Map();
    const theirsFor = new Map();
    const lines = fs.readFileSync(path.join(traceDir, name), 'utf8').split('\n').filter(Boolean);
    const unfinished = traceEndProblem(lines, src);
    if (unfinished) {
      bad++;
      if (shown.length < 10) shown.push(`${stem}: ${unfinished}`);
      continue;
    }
    for (const line of lines.slice(0, -1)) {
      const t = JSON.parse(line);
      if (t.op === 'deserialize') {
        // An empty upstream state resets the VM, as VM deserialize always
        // does. Upstream scanners that keep their payload on an empty buffer
        // (Lua, Swift below four bytes, Bash's heredocs) differ from this
        // after a nonzero state, and the replay cannot see it; their
        // program headers say so.
        if (!stateful || t.bytes === '') {
          vm.deserialize(unhex(t.bytes));
          continue;
        }
        const ours = oursFor.get(t.bytes);
        if (ours === undefined) {
          bad++;
          if (shown.length < 10) {
            shown.push(`${stem} deserialize: upstream state ${t.bytes} was never serialized`);
          }
          continue;
        }
        vm.deserialize(unhex(ours));
        continue;
      }
      if (t.op === 'serialize') {
        states++;
        const got = hex(vm.serialize());
        if (!stateful) {
          if (got !== t.bytes) {
            bad++;
            if (shown.length < 10) shown.push(`${stem} serialize: want ${t.bytes}, got ${got}`);
          }
          continue;
        }
        const seenOurs = oursFor.get(t.bytes);
        const seenTheirs = theirsFor.get(got);
        if (seenOurs !== undefined && seenOurs !== got) {
          bad++;
          if (shown.length < 10) {
            shown.push(`${stem} state: upstream ${t.bytes} was ${seenOurs}, now ${got}`);
          }
        } else if (seenTheirs !== undefined && seenTheirs !== t.bytes) {
          bad++;
          if (shown.length < 10) {
            shown.push(`${stem} state: ours ${got} was upstream ${seenTheirs}, now ${t.bytes}`);
          }
        }
        oursFor.set(t.bytes, got);
        theirsFor.set(got, t.bytes);
        continue;
      }
      calls++;
      const lexer = new ByteLexer(src, t.cur0);
      const la = lexer.lookahead();
      // If the recorder and we are not looking at the same character, nothing
      // below this line means anything.
      const expectedLa = t.la0 === 0 && lexer.atEof() ? 0 : t.la0;
      const result = vm.scan(lexer, bits(t.valid));
      const got = {
        ret: result.ok ? 1 : 0,
        sym: result.ok ? result.symbol : -1,
        ops: lexer.ops.join(''),
        cur1: lexer.cur,
      };
      const want = { ret: t.ret, sym: t.sym, ops: t.ops, cur1: t.cur1 };
      if (
        la !== expectedLa ||
        got.ret !== want.ret || got.sym !== want.sym ||
        got.ops !== want.ops || got.cur1 !== want.cur1
      ) {
        bad++;
        if (shown.length < 10) {
          shown.push(
            `${stem} @${t.cur0} la=${la}/${expectedLa} valid=[${t.valid}]\n` +
            `    want ${JSON.stringify(want)}\n    got  ${JSON.stringify(got)}`,
          );
        }
      }
    }
  }
  return { language, files, calls, bad, states, shown };
}

const args = process.argv.slice(2);
const tracesAt = args.indexOf('--traces');
if (tracesAt !== -1) {
  TRACES = path.resolve(args[tracesAt + 1]);
  args.splice(tracesAt, 2);
}
const languages = args.includes('--all')
  ? fs.readdirSync(SCANNERS).filter((n) => n.endsWith('.svm')).map((n) => n.slice(0, -4)).sort()
  : args;
if (languages.length === 0) {
  console.error('usage: ts_scanner_replay.mjs [--traces DIR] <language>... | --all');
  process.exit(2);
}

let failed = 0;
for (const language of languages) {
  const r = replay(language);
  if (r.skipped) {
    console.log(`${language.padEnd(12)} skipped -- ${r.skipped}`);
    continue;
  }
  for (const line of r.shown) console.log(`  MISMATCH ${line}`);
  console.log(
    `${language.padEnd(12)} ${String(r.files).padStart(3)} files  ` +
    `${String(r.calls).padStart(7)} calls  ` +
    `${String(r.states).padStart(6)} states  ` +
    (r.bad === 0 ? 'no mismatches' : `${r.bad} MISMATCHES`),
  );
  if (r.bad) failed++;
}
process.exit(failed ? 1 : 0);
