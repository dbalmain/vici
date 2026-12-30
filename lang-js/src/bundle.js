// The JavaScript runtime: package + tree -> text. Single file, no dependencies.
//
// Width is counted in Unicode scalar values throughout -- `[...s].length`,
// never `.length`, which counts UTF-16 code units and would put an astral
// character at two columns here and one in Rust.

import { Refusal } from "./refusal.js";

function validateTree(root, bytes) {
  validateNode(root, bytes);
}

function invalidOffset(node, edge, offset) {
  const got = offset === undefined ? "missing" : JSON.stringify(offset);
  throw new Refusal(
    `malformed tree: node \`${node?.type}\` has invalid ${edge} offset ${got}; ` +
    "expected a non-negative integer",
  );
}

function invalidRange(node, why) {
  throw new Refusal(`malformed tree: node \`${node?.type}\` ${why}`);
}

function validateNode(node, bytes) {
  const start = node?.start;
  const end = node?.end;
  if (!Number.isSafeInteger(start) || start < 0) invalidOffset(node, "start", start);
  if (!Number.isSafeInteger(end) || end < 0) invalidOffset(node, "end", end);
  if (start > end) invalidRange(node, `has reversed range ${start}..${end}`);
  if (end > bytes.length) {
    invalidRange(node, `range ${start}..${end} ends past the source length ${bytes.length}`);
  }
  // TextEncoder produced valid UTF-8, so an interior edge is invalid exactly
  // when it points at a continuation byte. This avoids decoding every node.
  if (start < bytes.length && (bytes[start] & 0xc0) === 0x80) {
    invalidRange(node, `start offset ${start} splits a UTF-8 character`);
  }
  if (end < bytes.length && (bytes[end] & 0xc0) === 0x80) {
    invalidRange(node, `end offset ${end} splits a UTF-8 character`);
  }
  for (const child of node.children ?? []) validateNode(child, bytes);
}

const FORMAT_PREFIX = "et-doc-rules/";
const MIN_FORMAT_VERSION = 1;
const MAX_FORMAT_VERSION = 4;
const MAX_MACRO_DEPTH = 32;

function formatName(version) {
  return `${FORMAT_PREFIX}${version}`;
}

function expectedFormats() {
  const names = [];
  for (let version = MIN_FORMAT_VERSION; version <= MAX_FORMAT_VERSION; version++) {
    names.push(`\`${formatName(version)}\``);
  }
  return names.join(" or ");
}

function unknownFormatMessage(found) {
  return `unknown package format \`${found}\`; expected ${expectedFormats()}`;
}

function parsePackageFormat(format) {
  if (typeof format !== "string" || !format.startsWith(FORMAT_PREFIX)) {
    throw new Refusal(unknownFormatMessage(format));
  }
  const version = Number(format.slice(FORMAT_PREFIX.length));
  // Canonical spelling only: `et-doc-rules/01` parses as 1 but must still
  // refuse, or a future `>= 2` predicate would accept it.
  if (
    !Number.isSafeInteger(version)
    || `${FORMAT_PREFIX}${version}` !== format
    || version < MIN_FORMAT_VERSION
    || version > MAX_FORMAT_VERSION
  ) {
    throw new Refusal(unknownFormatMessage(format));
  }
  return version;
}

function allowsWhitespaceNodes(version) {
  return version >= 2;
}

function allowsSourcePartitions(version) {
  return version >= 3;
}

function allowsTrailMin(version) {
  return version >= 4;
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function macroIndex(value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Refusal(`\`$\` hole index must be a non-negative integer, got ${JSON.stringify(value)}`);
  }
  return value;
}

function macroArity(value, holesAllowed) {
  if (!Array.isArray(value)) return 0;
  if (value[0] === "$") {
    if (!holesAllowed) throw new Refusal("`$` hole is only valid inside a `defs` body");
    if (value.length !== 2) {
      throw new Refusal(`\`$\` hole takes 1 operand, got ${Math.max(value.length - 1, 0)}`);
    }
    return macroIndex(value[1]) + 1;
  }
  return value.reduce((arity, part) => Math.max(arity, macroArity(part, holesAllowed)), 0);
}

function useName(value) {
  if (typeof value[1] !== "string") {
    throw new Refusal("`use` requires a definition name as its first operand");
  }
  return value[1];
}

function validateUses(value, arities) {
  if (!Array.isArray(value)) return;
  if (value[0] === "use") {
    const name = useName(value);
    if (!arities.has(name)) throw new Refusal(`unknown definition \`${name}\``);
    const expected = arities.get(name);
    const actual = Math.max(value.length - 2, 0);
    if (actual < expected) {
      throw new Refusal(
        `\`$\` hole ${expected - 1} in definition \`${name}\` is out of range for ${actual} arguments`,
      );
    }
    if (actual > expected) {
      throw new Refusal(`definition \`${name}\` expects ${expected} arguments, got ${actual}`);
    }
  }
  value.forEach((part) => validateUses(part, arities));
}

function directUses(value, names) {
  if (!Array.isArray(value)) return;
  if (value[0] === "use" && typeof value[1] === "string") names.push(value[1]);
  value.forEach((part) => directUses(part, names));
}

function validateMacroPath(name, defs, stack) {
  const at = stack.indexOf(name);
  if (at >= 0) {
    throw new Refusal(`definition cycle: ${[...stack.slice(at), name].join(" -> ")}`);
  }
  if (stack.length >= MAX_MACRO_DEPTH) {
    throw new Refusal(`definition nesting exceeds the maximum depth of ${MAX_MACRO_DEPTH}`);
  }
  stack.push(name);
  const nested = [];
  directUses(defs[name], nested);
  nested.forEach((next) => validateMacroPath(next, defs, stack));
  stack.pop();
}

function expandValue(value, defs, arities, stack, args) {
  if (!Array.isArray(value)) return value;
  if (value[0] === "$") {
    const index = macroIndex(value[1]);
    if (!args || index >= args.length) {
      throw new Refusal(`\`$\` hole ${index} is out of range outside a definition expansion`);
    }
    return args[index];
  }
  if (value[0] === "use") {
    const name = useName(value);
    const expandedArgs = value.slice(2).map((arg) => expandValue(arg, defs, arities, stack, args));
    const expected = arities.get(name);
    if (expandedArgs.length !== expected) {
      throw new Refusal(`definition \`${name}\` expects ${expected} arguments, got ${expandedArgs.length}`);
    }
    const at = stack.indexOf(name);
    if (at >= 0) {
      throw new Refusal(`definition cycle: ${[...stack.slice(at), name].join(" -> ")}`);
    }
    if (stack.length >= MAX_MACRO_DEPTH) {
      throw new Refusal(`definition nesting exceeds the maximum depth of ${MAX_MACRO_DEPTH}`);
    }
    stack.push(name);
    const expanded = expandValue(defs[name], defs, arities, stack, expandedArgs);
    stack.pop();
    return expanded;
  }
  return value.map((part) => expandValue(part, defs, arities, stack, args));
}

function literal(value) {
  if (typeof value !== "string") {
    throw new Refusal(`expected a string, got ${JSON.stringify(value)}`);
  }
}

// The pin's refusal names the JSON type. Embedding the value cannot be
// shared: JSON.parse drops the spelling of 1.0, -0.0 and [1.0], and the
// two value displays disagree on object key order.
function trailPinRefusal(value) {
  let kind;
  if (value === null) kind = "null";
  else if (Array.isArray(value)) kind = "an array";
  else if (typeof value === "number") kind = "a number";
  else if (typeof value === "string") kind = "a string";
  else kind = "an object";
  return new Refusal(`\`trail\` pin must be a boolean, got ${kind}`);
}

function count(value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Refusal(`expected a non-negative integer, got ${JSON.stringify(value)}`);
  }
}

function nodeTypes(value) {
  if (!Array.isArray(value)) {
    throw new Refusal(`expected a list of node types, got ${JSON.stringify(value)}`);
  }
  value.forEach(literal);
}

function validatePredicate(value) {
  if (!Array.isArray(value)) {
    throw new Refusal(`predicate must be an array, got ${JSON.stringify(value)}`);
  }
  if (value[0] === "count" && value.length === 3) {
    parseSelector(value[1]);
    count(value[2]);
    return;
  }
  if (value[0] === "child-count" && value.length === 4) {
    parseSelector(value[1]);
    parseSelector(value[2]);
    count(value[3]);
    return;
  }
  if (value[0] === "all" && value.length === 3) {
    parseSelector(value[1]);
    nodeTypes(value[2]);
    return;
  }
  if (value[0] === "text" && value.length === 3) {
    if (!Array.isArray(value[1]) || value[1].length === 0) {
      throw new Refusal("text predicate path must be a non-empty list");
    }
    value[1].forEach(parseSelector);
    nodeTypes(value[2]);
    return;
  }
  if (value[0] === "multiline" && value.length === 2) {
    if (!Array.isArray(value[1]) || value[1].length === 0) {
      throw new Refusal("multiline predicate path must be a non-empty list");
    }
    value[1].forEach(parseSelector);
    return;
  }
  if (value[0] === "source-multiline" && value.length === 1) return;
  throw new Refusal(`unknown predicate ${JSON.stringify(value)}`);
}

function validateExpr(value) {
  if (!Array.isArray(value)) {
    throw new Refusal(`expression must be an array, got ${JSON.stringify(value)}`);
  }
  if (value.length === 0) return;
  const [op, ...rest] = value;
  if (typeof op !== "string") {
    throw new Refusal(`opcode must be a string, got ${JSON.stringify(op)}`);
  }
  const arity = (n) => {
    if (rest.length !== n) throw new Refusal(`\`${op}\` takes ${n} operands, got ${rest.length}`);
  };
  switch (op) {
    case "seq":
    case "indent":
    case "cellblock":
      rest.forEach(validateExpr);
      return;
    case "prefix": {
      if (rest.length < 1) throw new Refusal("`prefix` takes a selector and a body");
      parseSelector(rest[0]);
      let body = rest.slice(1);
      if (typeof body[0] === "string") {
        const mode = body.shift();
        if (!["source", "spaces", "marker"].includes(mode)) {
          throw new Refusal(
            `unknown \`prefix\` mode \`${mode}\`; expected \`source\`, \`spaces\` or \`marker\``,
          );
        }
      }
      body.forEach(validateExpr);
      return;
    }
    case "paren": {
      const body = typeof rest[0] === "boolean" ? rest.slice(1) : rest;
      body.forEach(validateExpr);
      return;
    }
    case "group": {
      takeGroupOptions(rest).body.forEach(validateExpr);
      return;
    }
    case "line":
    case "soft":
    case "hard":
    case "sp":
    case "verbatim":
    case "srcline":
    case "srcsoft":
    case "srcgap":
    case "cell":
    case "srcbreak":
    case "table":
      arity(0);
      return;
    case "child":
    case "autoparen":
    case "discard":
      arity(1);
      parseSelector(rest[0]);
      return;
    case "tok":
      arity(1);
      literal(rest[0]);
      return;
    case "trail": {
      // Absent is the pin. An older runtime rejects the third operand by
      // arity, so a package that opts out cannot be misread as today's behaviour.
      if (rest.length !== 2 && rest.length !== 3) {
        throw new Refusal(`\`trail\` takes 2 or 3 operands, got ${rest.length}`);
      }
      literal(rest[0]);
      parseSelector(rest[1]);
      if (rest.length === 3 && typeof rest[2] !== "boolean") {
        throw trailPinRefusal(rest[2]);
      }
      return;
    }
    case "srctrail":
    case "drop":
      arity(1);
      literal(rest[0]);
      return;
    case "blank":
      if (rest.length < 1 || rest.length > 3) {
        throw new Refusal(`\`blank\` takes 1 to 3 operands, got ${rest.length}`);
      }
      count(rest[0]);
      if (rest.length === 2) nodeTypes(rest[1]);
      if (rest.length === 3) {
        nodeTypes(rest[1]);
        nodeTypes(rest[2]);
      }
      return;
    case "each":
    case "fill":
    case "opt":
      arity(2);
      parseSelector(rest[0]);
      validateExpr(rest[1]);
      return;
    case "repeat":
      arity(1);
      validateExpr(rest[0]);
      return;
    case "flatten":
      arity(2);
      literal(rest[0]);
      validateExpr(rest[1]);
      return;
    case "when":
      arity(3);
      validatePredicate(rest[0]);
      validateExpr(rest[1]);
      validateExpr(rest[2]);
      return;
    default:
      throw new Refusal(`unknown opcode \`${op}\``);
  }
}

/** Expansion is work proportional to the package, not the tree, and Rust does
 *  it once in `Package::load`. Memoising keeps the same shape here without
 *  changing an entry point that takes a raw package. A throw is never cached,
 *  so a malformed package refuses every call. */
const loaded = new WeakMap();

function loadPackage(pkg) {
  const hit = loaded.get(pkg);
  if (hit !== undefined) return hit;
  const ready = buildPackage(pkg);
  loaded.set(pkg, ready);
  return ready;
}

// Whitespace-shaped header fields: a count, never a string, so no package can
// put arbitrary text in the output. `MAX_GAP` makes a typo a named error.
const MAX_GAP = 8;

/** Absent is black's threshold on every format. The format gate runs in
 *  `assertHeaderVersions`, before this value check. The refusal does not
 *  quote the value: a JavaScript number cannot reproduce serde_json's
 *  spelling of `-1.0`, an unsafe integer, or an object's key order. */
function trailMinField(pkg) {
  if (pkg.trail_min === undefined) return 2;
  const value = pkg.trail_min;
  if (Object.is(value, -0)) return 0;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Refusal("`trail_min` must be a non-negative safe integer");
  }
  return value;
}

/** Oldest capability first. A package that declares two headers its format
 *  does not allow reports the older one. Explicit null counts as present.
 *  These gates run before the value checks in `buildPackage`. Rust can still
 *  reject a typed field while deserializing, before `TryFrom` reaches them
 *  (`comment_gap: -1` on format 1). */
function assertHeaderVersions(pkg, version) {
  if (pkg.whitespace_nodes !== undefined && !allowsWhitespaceNodes(version)) {
    throw new Refusal("`whitespace_nodes` requires package format et-doc-rules/2 or later");
  }
  if (pkg.source_partitions !== undefined && !allowsSourcePartitions(version)) {
    throw new Refusal("`source_partitions` requires package format et-doc-rules/3");
  }
  if (pkg.trail_min !== undefined && !allowsTrailMin(version)) {
    throw new Refusal("`trail_min` requires package format et-doc-rules/4");
  }
}

function gapField(pkg, name) {
  const value = pkg[name] === undefined ? 1 : pkg[name];
  if (!Number.isInteger(value) || value < 0) {
    throw new Refusal(`\`${name}\` must be a non-negative integer, got ${value}`);
  }
  if (value > MAX_GAP) {
    throw new Refusal(`\`${name}\` is ${value}; the most allowed is ${MAX_GAP}`);
  }
  return value;
}

// Field names of a left-nested operator spine. A package that says nothing
// gets tree-sitter's usual three, which is today's behaviour exactly.
const FLATTEN_FIELD_KEYS = ["left", "operator", "right"];

function flattenFields(pkg) {
  const value = pkg.flatten_fields;
  if (value === undefined) {
    return { left: "left", operator: "operator", right: "right" };
  }
  if (!isObject(value)) {
    throw new Refusal(`\`flatten_fields\` must be an object, got ${JSON.stringify(value)}`);
  }
  const unknown = Object.keys(value)
    .filter((key) => !FLATTEN_FIELD_KEYS.includes(key))
    .sort();
  if (unknown.length > 0) {
    throw new Refusal(`\`flatten_fields\` has unknown field \`${unknown[0]}\``);
  }
  const names = {};
  for (const key of FLATTEN_FIELD_KEYS) {
    if (!Object.hasOwn(value, key)) {
      throw new Refusal(`\`flatten_fields\` is missing \`${key}\``);
    }
    const raw = value[key];
    if (typeof raw !== "string" || raw.length === 0) {
      throw new Refusal(
        `\`flatten_fields.${key}\` must be a non-empty string, got ${JSON.stringify(raw)}`,
      );
    }
    names[key] = raw;
  }
  if (names.left === names.operator || names.left === names.right || names.operator === names.right) {
    throw new Refusal("`flatten_fields` field names must be distinct");
  }
  return names;
}

function commentCellsField(pkg) {
  const raw = pkg.comment_cells;
  if (raw === undefined || raw === false) return CELLS_OFF;
  if (raw === true) return CELLS_ALL;
  if (raw === "block") return CELLS_BLOCK;
  throw new Refusal('`comment_cells` must be a boolean or "block"');
}

function tabStopField(pkg, comment_cells) {
  const stop = pkg.tab_stop === undefined ? 0 : pkg.tab_stop;
  if (!Number.isSafeInteger(stop) || stop < 0) {
    throw new Refusal("`tab_stop` must be a non-negative safe integer");
  }
  if (stop > 0) {
    if (pkg.tab_indent) {
      throw new Refusal("`tab_stop` and `tab_indent` both spell the indent; pick one");
    }
    if (comment_cells !== CELLS_OFF) {
      throw new Refusal("`tab_stop` and `comment_cells` disagree about columns");
    }
  }
  return stop;
}

/** Same shape Rust deserialises: a package that loads in one runtime and
 *  refuses in the other is a parity break no corpus can see. */
function gapOwnerField(pkg) {
  const raw = pkg.gap_owner;
  if (raw === undefined) return;
  if (!isObject(raw)) throw new Refusal("`gap_owner` must be an object");
  Object.entries(raw).forEach(([parent, kinds]) => {
    if (!Array.isArray(kinds) || kinds.some((kind) => typeof kind !== "string")) {
      throw new Refusal(`\`gap_owner.${parent}\` must be an array of node types`);
    }
  });
}

/** Same shape Rust deserialises. See `gap_owner` above -- this is its mirror,
 *  and a package that loads in one runtime and refuses in the other is a
 *  parity break no corpus can see. */
function blankOwnerField(pkg) {
  const raw = pkg.blank_owner;
  if (raw === undefined) return;
  if (!Array.isArray(raw) || raw.some((kind) => typeof kind !== "string")) {
    throw new Refusal("`blank_owner` must be an array of node types");
  }
}

function commentBeforeField(pkg) {
  const raw = pkg.comment_before;
  if (raw === undefined) return;
  if (!Array.isArray(raw) || raw.some((kind) => typeof kind !== "string")) {
    throw new Refusal("`comment_before` must be an array of node types");
  }
}

function buildPackage(pkg) {
  const version = parsePackageFormat(pkg.format);
  assertHeaderVersions(pkg, version);
  const comment_cells = commentCellsField(pkg);
  // `comment_gap` stays above the overlap checks: Rust rejects a negative gap
  // while deserializing, before either. Overlaps then `trail_min` then
  // `tab_stop` is Rust's TryFrom order. Checking `trail_min` any earlier lets
  // a null hide an overlap, or lose to the tab-indent conflict.
  const comment_gap = gapField(pkg, "comment_gap");
  const blank_cap = gapField(pkg, "blank_cap");
  gapOwnerField(pkg);
  blankOwnerField(pkg);
  commentBeforeField(pkg);
  if (pkg.comment_to_lf !== undefined && typeof pkg.comment_to_lf !== "boolean") {
    throw new Refusal("`comment_to_lf` must be true or false");
  }
  if (pkg.whitespace_nodes !== undefined) {
    nodeTypes(pkg.whitespace_nodes);
    if (pkg.whitespace_nodes.some((kind) => (pkg.comments ?? []).includes(kind))) {
      throw new Refusal("`whitespace_nodes` and `comments` must not overlap");
    }
  }
  if (pkg.source_partitions !== undefined) {
    nodeTypes(pkg.source_partitions);
    if (pkg.source_partitions.some((kind) => (pkg.comments ?? []).includes(kind))) {
      throw new Refusal("`source_partitions` and `comments` must not overlap");
    }
    if (pkg.source_partitions.some((kind) => (pkg.whitespace_nodes ?? []).includes(kind))) {
      throw new Refusal("`source_partitions` and `whitespace_nodes` must not overlap");
    }
  }
  const trail_min = trailMinField(pkg);
  const tab_stop = tabStopField(pkg, comment_cells);
  const flatten_fields = flattenFields(pkg);
  const defs = pkg.defs === undefined ? {} : pkg.defs;
  if (!isObject(defs)) throw new Refusal("`defs` must be an object");
  if (!isObject(pkg.rules)) throw new Refusal("`rules` must be an object");

  const arities = new Map();
  Object.entries(defs).forEach(([name, body]) => {
    if (!Array.isArray(body)) throw new Refusal(`definition \`${name}\` body must be an array`);
    arities.set(name, macroArity(body, true));
  });
  Object.values(pkg.rules).forEach((rule) => macroArity(rule, false));
  [...Object.values(defs), ...Object.values(pkg.rules)].forEach((body) =>
    validateUses(body, arities),
  );
  Object.keys(defs).forEach((name) => validateMacroPath(name, defs, []));

  const rules = Object.fromEntries(
    Object.entries(pkg.rules).map(([name, rule]) => {
      const expanded = expandValue(rule, defs, arities, [], undefined);
      validateExpr(expanded);
      return [name, expanded];
    }),
  );
  return {
    ...pkg,
    comment_cells,
    tab_stop,
    comment_gap,
    blank_cap,
    trail_min,
    flatten_fields,
    rules,
  };
}

// ---------------------------------------------------------------- the Doc IR

// Each node caches `brk`: does it force enclosing groups to break? A line
// suffix deliberately does not propagate -- trailing comments break their
// parent through an explicit `breakParent` instead.
const text = (s) => ({ k: "text", s, brk: false });
const concat = (parts) => ({ k: "concat", parts, brk: parts.some((p) => p.brk) });
const group = (d, max, ignoreSuffix = false) => {
  const node = { k: "group", d, brk: d.brk, ignoreSuffix };
  if (max != null) node.max = max;
  return node;
};

function parseGroupMax(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 1) {
    throw new Refusal(`\`group\` max must be a fraction in (0, 1], got ${JSON.stringify(value)}`);
  }
  return value;
}

/** Leading operands of `group`: at most one fraction and `ignore-suffix`, either order. */
function takeGroupOptions(rest) {
  let max;
  let ignoreSuffix = false;
  let at = 0;
  while (at < rest.length) {
    const head = rest[at];
    if (typeof head === "number") {
      if (max !== undefined) throw new Refusal("`group` takes at most one fraction cap");
      max = parseGroupMax(head);
      at++;
      continue;
    }
    if (typeof head === "string") {
      if (head !== "ignore-suffix") {
        throw new Refusal(`unknown \`group\` mode \`${head}\`; expected \`ignore-suffix\``);
      }
      if (ignoreSuffix) throw new Refusal("`group` takes `ignore-suffix` at most once");
      ignoreSuffix = true;
      at++;
      continue;
    }
    break;
  }
  return { max, ignoreSuffix, body: rest.slice(at) };
}

const indent = (unit, d) => ({ k: "indent", unit, blank: undefined, d, brk: d.brk });
const resetIndent = { k: "resetIndent", brk: false };
const prefixIndent = (unit, blank, d) => concat([
  { k: "indent", unit, blank, d, brk: d.brk },
  resetIndent,
]);
const line = { k: "line", brk: false };
const soft = { k: "soft", brk: false };
const hard = { k: "hard", brk: true };
const breakParent = { k: "breakParent", brk: true };
const nil = concat([]);
const ifBreak = (b, f) => ({ k: "ifBreak", b, f, brk: false });
const suffix = (d) => ({ k: "suffix", d, brk: false });
const cell = { k: "cell", brk: false };
const cellBreak = { k: "cellBreak", brk: false };
const fillDoc = (parts) => {
  if (parts.length === 0) return nil;
  let next = { k: "fill", content: parts.at(-1), tail: undefined, brk: parts.at(-1).brk };
  for (let i = parts.length - 2; i >= 0; i -= 2) {
    const whitespace = parts[i];
    const content = parts[i - 1];
    next = {
      k: "fill",
      content,
      tail: { whitespace, next },
      brk: content.brk || whitespace.brk || next.brk,
    };
  }
  return next;
};

const width = (s) => [...s].length;

// ------------------------------------------------------- pipe-table alignment

/** A ruler cell: dashes, optionally anchored by a colon at either end. */
const RULER = /^:?-+:?$/;

/** Widen `cell` to `w` columns. `a` is the ruler's shape: "-", ":-", "-:" or
 *  ":-:" for none, left, right and centre. Centre rounds the shorter half
 *  down to the left, which is what prettier does with an odd remainder. */
function tableCell(cell, w, a) {
  const gap = Math.max(w - width(cell), 0);
  if (a === "-:") return " ".repeat(gap) + cell;
  if (a === ":-:") {
    const left = Math.floor(gap / 2);
    return " ".repeat(left) + cell + " ".repeat(gap - left);
  }
  return cell + " ".repeat(gap);
}

/** The ruler cell for a column of `w` columns, regenerated rather than
 *  padded: the source's own dash count carries no information once the
 *  column width is known, and `:-` has to grow to reach it. */
function tableRule(w, a) {
  if (a === ":-:") return `:${"-".repeat(w - 2)}:`;
  if (a === ":-") return `:${"-".repeat(w - 1)}`;
  if (a === "-:") return `${"-".repeat(w - 1)}:`;
  return "-".repeat(w);
}


// ----------------------------------------------------------------- the printer

const FLAT = 0;
const BREAK = 1;

/** Does `next` fit in `rem` columns, given the work still on the printer's
 *  stack? Measuring the rest of the line -- not just the group -- is what
 *  makes a trailing `)` or a trailing comment count against the budget. */
function fits(next, rest, rem, mustBeFlat = false, ignoreSuffix = false) {
  const stack = [next];
  let restAt = rest.length;
  for (;;) {
    if (rem < 0) return false;
    let cmd = stack.pop();
    if (cmd === undefined) {
      if (restAt === 0) return true;
      cmd = rest[--restAt];
    }
    const [ind, mode, doc] = cmd;
    switch (doc.k) {
      case "text": {
        const nl = doc.s.indexOf("\n");
        rem -= width(nl < 0 ? doc.s : doc.s.slice(0, nl));
        if (nl >= 0) return rem >= 0;
        break;
      }
      case "concat":
        for (let i = doc.parts.length - 1; i >= 0; i--) stack.push([ind, mode, doc.parts[i]]);
        break;
      case "group":
        if (mustBeFlat && doc.brk) return false;
        stack.push([ind, doc.brk ? BREAK : mode, doc.d]);
        break;
      case "fill":
        if (doc.tail !== undefined) {
          stack.push([ind, mode, doc.tail.next], [ind, mode, doc.tail.whitespace]);
        }
        stack.push([ind, mode, doc.content]);
        break;
      case "indent":
        stack.push([pushIndent(ind, doc.unit, doc.blank), mode, doc.d]);
        break;
      case "line":
        if (mode === BREAK) return true;
        rem -= 1;
        break;
      case "soft":
        if (mode === BREAK) return true;
        break;
      case "hard":
        return true;
      case "ifBreak":
        stack.push([ind, mode, mode === BREAK ? doc.b : doc.f]);
        break;
      // Black and taplo count a trailing comment. A group opts out with
      // `ignoreSuffix`: decorate emits the suffix after the group, so it is
      // on `rest` here, and skipping it is what lets the group stay flat.
      // A breakParent inside the group still pins it.
      case "suffix":
        if (!ignoreSuffix) stack.push([ind, FLAT, doc.d]);
        break;
      case "cell":
      case "cellBreak":
      case "resetIndent":
        break;
    }
  }
}

/** Indentation is written lazily, so a blank line is genuinely empty. */
// Respell a finished indent column as tabs to `stop`, then spaces. All-space
// indents only: a nested region's own tab unit is not ours to guess. The
// column count does not move, so nothing already measured does either.
function respell(ind, stop) {
  if (stop === 0 || ind.length === 0 || /[^ ]/.test(ind)) return ind;
  return "\t".repeat(Math.floor(ind.length / stop)) + " ".repeat(ind.length % stop);
}

const rootIndent = () => ({ full: "", blank: "" });

function pushIndent(ind, unit, blank) {
  return {
    full: ind.full + unit,
    blank: blank === undefined ? ind.blank : ind.full + blank,
  };
}

function print(doc, cols, tabStop = 0) {
  const out = [];
  let pos = 0;
  let pending = "";
  let pendingBlank = "";
  let suffixes = [];
  let stack = [[rootIndent(), BREAK, doc]];

  const write = (s) => {
    if (pending.length > 0) {
      out.push(pending);
      pending = "";
    }
    pendingBlank = "";
    out.push(s);
  };

  for (;;) {
    let cmd;
    while ((cmd = stack.pop()) !== undefined) {
      const [ind, mode, d] = cmd;
      switch (d.k) {
        case "text": {
          if (d.s === "") break;
          write(d.s);
          const nl = d.s.lastIndexOf("\n");
          pos = nl < 0 ? pos + width(d.s) : width(d.s.slice(nl + 1));
          break;
        }
        case "concat":
          for (let i = d.parts.length - 1; i >= 0; i--) stack.push([ind, mode, d.parts[i]]);
          break;
        case "indent":
          stack.push([pushIndent(ind, d.unit, d.blank), mode, d.d]);
          break;
        case "group": {
          let flat = !d.brk && fits([ind, FLAT, d.d], stack, cols - pos, false, d.ignoreSuffix);
          if (flat && d.max != null) {
            flat = fits([ind, FLAT, d.d], [], Math.round(d.max * cols), false, d.ignoreSuffix);
          }
          stack.push([ind, flat ? FLAT : BREAK, d.d]);
          break;
        }
        case "fill": {
          const rem = cols - pos;
          const contentFits = fits([ind, FLAT, d.content], [], rem, true);
          if (d.tail === undefined) {
            stack.push([ind, contentFits ? FLAT : BREAK, d.content]);
            break;
          }
          const bothFit = fits(
            [
              ind,
              FLAT,
              concat([d.content, d.tail.whitespace, d.tail.next.content]),
            ],
            [],
            rem,
            true,
          );
          stack.push(
            [ind, mode, d.tail.next],
            [ind, bothFit ? FLAT : BREAK, d.tail.whitespace],
            [ind, contentFits ? FLAT : BREAK, d.content],
          );
          break;
        }
        case "line":
        case "soft":
        case "hard": {
          // A queued suffix means a break is due: every suffix travels with a
          // breakParent, so its group is open. A fill separator is the one that
          // picks its mode without consulting forced breaks. FINDINGS 33.
          const m = suffixes.length > 0 ? BREAK : mode;
          const breaking = m === BREAK || d.k === "hard";
          if (breaking && suffixes.length > 0) {
            stack.push([ind, m, d], ...suffixes.reverse());
            suffixes = [];
            break;
          }
          if (breaking) {
            if (pendingBlank.length > 0) out.push(pendingBlank);
            out.push("\n");
            pending = respell(ind.full, tabStop);
            pendingBlank = ind.blank;
            pos = width(ind.full);
          } else if (d.k === "line") {
            write(" ");
            pos += 1;
          }
          break;
        }
        case "ifBreak":
          stack.push([ind, mode, mode === BREAK ? d.b : d.f]);
          break;
        case "suffix":
          suffixes.push([ind, BREAK, d.d]);
          break;
        case "resetIndent":
          if (pending.length > 0) {
            pending = respell(ind.full, tabStop);
            pendingBlank = ind.blank;
            pos = width(ind.full);
          }
          break;
        case "cell":
          write("\v");
          break;
        case "cellBreak":
          if (suffixes.length > 0) {
            stack.push(cmd, ...suffixes.reverse());
            suffixes = [];
            break;
          }
          write("\f");
          break;
      }
    }
    if (suffixes.length === 0) return out.join("");
    stack = suffixes.reverse();
    suffixes = [];
  }
}

// ------------------------------------------------ cell alignment
// print() emits vertical tabs for ["cell"] and formfeeds for ["cellblock"].
// The pass aligns marked runs; outside a cellblock only a trailing comment
// cell participates.

const CELL_MARK = "\v";

// `comment_cells` scope. gofmt aligns a trailing comment wherever consecutive
// lines carry one; rustfmt aligns them on list items only. "block" is the
// latter: markers are emitted everywhere, but outside a `cellblock` they
// collapse to the plain comment gap instead of forming a column.
const CELLS_OFF = "off";
const CELLS_ALL = "all";
const CELLS_BLOCK = "block";

// A closer's trailing comment must not join the column above it. The node the
// comment attaches to is a token here, and only these end a construct -- a
// separator comma is a token too, and in Rust it is exactly where a list
// item's comment lands (FINDINGS 22).
const CELL_CLOSERS = new Set(["}", ")", "]"]);

// rustfmt keeps a trailing-comment column only while every row that *could*
// fit still does; a row that would be pushed past the width closes the column
// and opens a new one (FINDINGS 22). A row too long to fit at any column is
// hopeless: it sets the column but never constrains it, which is why a very
// long field can share a column with its shorter neighbours while a short one
// above them drops out. gofmt has no width and never does this, so `cols`
// undefined means "one run, as before".
function emitRun(lines, at, rows, indents, cols) {
  if (cols === undefined) {
    cellTabwrite(lines, at, rows, indents);
    return;
  }
  const body = (r) => rows[r][rows[r].length - 2] ?? "";
  const note = (r) => rows[r][rows[r].length - 1] ?? "";
  const hopeless = (r) => width(indents[r]) + width(body(r)) + 1 + width(note(r)) > cols;
  const holds = (from, to, column) => {
    for (let r = from; r <= to; r++) {
      if (hopeless(r)) continue;
      if (width(indents[r]) + column + width(note(r)) > cols) return false;
    }
    return true;
  };
  const flushRange = (from, to) => {
    cellTabwrite(lines, at.slice(from, to + 1), rows.slice(from, to + 1), indents.slice(from, to + 1));
  };

  let start = 0;
  let wide = 0;
  for (let r = 0; r < rows.length; r++) {
    const candidate = Math.max(wide, width(body(r)));
    if (r > start && !holds(start, r, candidate + 1)) {
      flushRange(start, r - 1);
      start = r;
      wide = width(body(r));
      continue;
    }
    wide = candidate;
  }
  flushRange(start, rows.length - 1);
}

function cellTabwrite(lines, at, rows, indents) {
  const columns = Math.max(0, ...rows.map((cells) => cells.length)) - 1;
  const pad = rows.map((cells) => Array(cells.length).fill(0));
  for (let c = 0; c < columns; c++) {
    let block = [];
    const close = () => {
      let wide = 0;
      for (const row of block) wide = Math.max(wide, width(rows[row][c]));
      if (wide > 0) for (const row of block) pad[row][c] = wide + 1;
      block = [];
    };
    for (let row = 0; row < rows.length; row++) {
      if (rows[row].length > c + 1) block.push(row);
      else close();
    }
    close();
  }
  rows.forEach((cells, row) => {
    let out = indents[row];
    cells.forEach((cell, c) => {
      out += cell;
      if (c + 1 < cells.length) out += " ".repeat(pad[row][c] - width(cell));
    });
    lines[at[row]] = out;
  });
}

function joinNonempty(cells) {
  return cells.filter((cell) => cell !== "").join(" ");
}

function collapseToCommentCells(lines) {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.includes(CELL_MARK)) continue;
    let at = 0;
    while (line[at] === " " || line[at] === "\t") at++;
    const cells = line.slice(at).split(CELL_MARK);
    const last = cells[cells.length - 1] ?? "";
    const comment = last.startsWith("//") || last.startsWith("/*");
    const body = joinNonempty(comment ? cells.slice(0, -1) : cells);
    lines[i] = comment
      ? `${line.slice(0, at)}${body}${CELL_MARK}${last}`
      : `${line.slice(0, at)}${body}`;
  }
}

function alignChunk(chunk, commentOnly, blockOnly, gap, cols) {
  if (!chunk.includes(CELL_MARK)) return chunk;
  const lines = chunk.split("\n");
  if (commentOnly) collapseToCommentCells(lines);
  if (commentOnly && blockOnly) {
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].includes(CELL_MARK)) lines[i] = lines[i].split(CELL_MARK).join(gap);
    }
    return lines.join("\n");
  }
  const parsed = lines.map((line) => {
    if (!line.includes(CELL_MARK)) return null;
    let at = 0;
    while (line[at] === " " || line[at] === "\t") at++;
    const cells = line.slice(at).split(CELL_MARK);
    const first = cells[0] ?? "";
    return {
      indent: line.slice(0, at),
      cells,
      closer: first.startsWith("}") || first.startsWith(")"),
    };
  });
  let at = [];
  let rows = [];
  let indents = [];
  const flush = () => {
    if (at.length > 0) emitRun(lines, at, rows, indents, cols);
    at = [];
    rows = [];
    indents = [];
  };
  parsed.forEach((row, i) => {
    if (row === null) {
      flush();
      return;
    }
    if (row.closer) {
      flush();
      cellTabwrite(lines, [i], [row.cells], [row.indent]);
      return;
    }
    if (at.length > 0 && indents[0] !== row.indent) flush();
    at.push(i);
    rows.push(row.cells);
    indents.push(row.indent);
  });
  flush();
  return lines.join("\n");
}

const MARKERS = /[\v\f]/;

/** Whether `doc` holds an alignment marker, and whether any of its text holds
 *  one of the two control characters `print` spells those markers with. */
function markers(doc) {
  let cells = false;
  let inText = false;
  const stack = [doc];
  while (stack.length > 0) {
    const d = stack.pop();
    if (d.k === "cell" || d.k === "cellBreak") cells = true;
    else if (d.k === "text") inText ||= MARKERS.test(d.s);
    else if (d.k === "concat") for (const part of d.parts) stack.push(part);
    else if (d.k === "ifBreak") stack.push(d.b, d.f);
    else if (d.k === "fill") {
      stack.push(d.content);
      if (d.tail !== undefined) stack.push(d.tail.whitespace, d.tail.next);
    } else if (d.d !== undefined) {
      // A `prefix` takes its indent unit from the source.
      if (d.k === "indent") inText ||= MARKERS.test(d.unit) || MARKERS.test(d.blank ?? "");
      stack.push(d.d);
    }
  }
  return { cells, inText };
}

function alignCells(input, blockOnly, gap, cols) {
  if (!input.includes(CELL_MARK) && !input.includes("\f")) return input;
  // Only the "block" scope models a reference that has a width at all.
  const limit = blockOnly ? cols : undefined;
  return input
    .split("\f")
    .map((chunk, i) => alignChunk(chunk, i % 2 === 0, blockOnly, gap, limit))
    .join("");
}

// ------------------------------------------------------- comment attachment

// Comments arrive as ordinary children. The runtime -- not the package --
// consumes them, by one language-independent rule: a comment alone on its line
// leads the next sibling that is not punctuation; a comment sharing a line
// with preceding code becomes a line suffix of the sibling before it; a
// comment with nothing left to lead trails the last non-punctuation sibling.
// The one exception is a package's own `comment_before` list: a comment
// directly after one of those items moves in front of it, unless the item is
// the node's first.
// Each is consumed exactly once and in order, so the partition the linearity
// invariant asks for still holds.

// Comment nodes are usually leaves with `text`. tree-sitter-rust's
// `line_comment` / `block_comment` are interior nodes instead (the `//`
// token is a child; the body is only in the source range). When `text`
// is missing we slice the source range and strip a trailing newline so
// a doc comment whose range includes the line ending does not emit an
// extra blank. A leaf prints its whole `text`, so a line feed it ends in
// (jq's `# a\` goes on over one) is not a gap as well.
function commentContentEnd(fmt, node) {
  if (typeof node.text === "string") return node.end;
  let end = node.end;
  while (end > node.start && (fmt.bytes[end - 1] === 0x0a || fmt.bytes[end - 1] === 0x0d)) {
    end--;
  }
  return end;
}

function commentText(fmt, node) {
  if (typeof node.text === "string") return node.text;
  return fmt.decoder.decode(fmt.bytes.subarray(node.start, commentContentEnd(fmt, node)));
}

// The end of a node's own content, which is not always `node.end`: a grammar
// may let a node swallow the line ending that terminates it, and the following
// gap then measures one newline short (FINDINGS 30). At most ONE line
// terminator comes off, and that bound is the whole trick -- markdown's
// atx_heading swallows exactly its newline while toml's table_array_element
// swallows the newline and the blank run after it, and removing all trailing
// whitespace cannot tell them apart. Tab, LF, FF, CR, space; not vertical tab,
// matching srcGap.
function ownsGapAfter(fmt, parent, child) {
  const kinds = fmt.gapOwner.get(parent);
  return kinds !== undefined && kinds.has(child);
}

/** `contentEnd` past the subtree: the deepest non-empty descendant's content
 *  end. Only where the package declares the owner -- measuring every gap this
 *  way double-counts (FINDINGS 30). */
function deepEnd(bytes, node) {
  const kids = node.children ?? [];
  for (let i = kids.length - 1; i >= 0; i--) {
    if (kids[i].end > kids[i].start) return deepEnd(bytes, kids[i]);
  }
  return contentEnd(bytes, node);
}

function contentEnd(bytes, node) {
  const end = Math.min(node.end, bytes.length);
  const start = Math.min(node.start, end);
  const horiz = (b) => b === 0x20 || b === 0x09 || b === 0x0c;
  let at = end;
  while (at > start && horiz(bytes[at - 1])) at -= 1;
  if (at > start && bytes[at - 1] === 0x0a) at -= 1;
  if (at > start && bytes[at - 1] === 0x0d) at -= 1;
  while (at > start && horiz(bytes[at - 1])) at -= 1;
  return at;
}

function newlinesBetween(bytes, from, to) {
  let n = 0;
  for (let i = Math.max(from, 0); i < Math.min(to, bytes.length); i++) {
    if (bytes[i] === 0x0a) n++;
  }
  return n;
}

/** Only declared whitespace-only leaves can become gap trivia. Injected
 *  roots belong to their own package even when their type happens to match. */
function whitespaceNode(fmt, node) {
  return fmt.whitespaceNodes.has(node.type) && node.language === undefined &&
    (node.children ?? []).length === 0 && typeof node.text === "string" &&
    !/[^\t\n\f\r ]/.test(node.text);
}

/** Consume whitespace trivia first, then attach comments to real items. */
function splitChildren(fmt, node) {
  const items = [];
  let lead = [];
  let prevEnd = node.start;
  let shallowEnd = node.start;

  for (const child of node.children ?? []) {
    // Consumed as gap trivia, before attachment: keep measuring from the last
    // real item so these bytes contribute to one gap, never two separators.
    if (whitespaceNode(fmt, child)) continue;
    const gap = newlinesBetween(fmt.bytes, prevEnd, child.start);
    shallowEnd = contentEnd(fmt.bytes, child);
    prevEnd = ownsGapAfter(fmt, node.type, child.type)
      ? deepEnd(fmt.bytes, child)
      : shallowEnd;

    if (fmt.comments.has(child.type)) {
      const last = items[items.length - 1];
      // Suffix only when the comment shares a line with the previous
      // item's content. A node's range can include trailing trivia
      // (tree-sitter-go's statement_list swallows the newline after
      // its last statement), which would make an own-line comment
      // look adjacent if we used node.end.
      const kids = last?.node.children ?? [];
      // Named `lastChildEnd`, not `contentEnd`: a local of that name would
      // shadow the contentEnd() function above for the rest of this block.
      const lastChildEnd = kids.length > 0 ? kids[kids.length - 1].end : last?.node.end;
      const shareLine = last && newlinesBetween(fmt.bytes, lastChildEnd, child.start) === 0;
      if (fmt.pkg.comment_to_lf) {
        // The CR can be the comment's last byte or the one after it.
        const bareCr = (at) => fmt.bytes[at] === 0x0d && fmt.bytes[at + 1] !== 0x0a;
        if (bareCr(child.end - 1) || bareCr(child.end)) {
          throw new Refusal(
            `a carriage return without a line feed follows the comment at byte ${child.start}`,
          );
        }
      }
      const text = commentText(fmt, child);
      const prev = items[items.length - 2];
      if (prev && fmt.commentBefore.has(last.node.type)) {
        if (shareLine && !last.lineBreak) prev.suffix.push(text);
        else {
          // A blank between an earlier lead and the item separates the two
          // comments now.
          const blanks = Math.max(gap - 1, last.gap);
          // Now the first thing in front of the item, so its gap is one of
          // the breaks before it.
          if (last.lead.length === 0) {
            last.blanks = Math.max(last.blanks, blanks);
            last.lineBreak = true;
          }
          last.lead.push({ text, blanks });
          last.gap = 0;
        }
      } else if (shareLine) last.suffix.push(text);
      else lead.push({ text, blanks: Math.max(gap - 1, 0) });
      // A rust doc comment's range includes its line ending. That
      // newline belongs to the following gap, not to the comment body.
      prevEnd = commentContentEnd(fmt, child);
      shallowEnd = prevEnd;
      continue;
    }
    // Punctuation cannot carry a leading comment: emitting it there would put
    // the comment at the wrong indent, outside the bracket it closes.
    const lineBreak = gap >= 1 || lead.length > 0;
    let take = [];
    if (!fmt.tokens.has(child.type)) {
      take = lead;
      lead = [];
    }
    items.push({
      node: child,
      lead: take,
      suffix: [],
      after: [],
      blanks: take.length > 0 ? take[0].blanks : Math.max(gap - 1, 0),
      gap: take.length > 0 ? Math.max(gap - 1, 0) : 0,
      lineBreak,
    });
  }

  const host = [...items].reverse().find((i) => !fmt.tokens.has(i.node.type));
  if (lead.length > 0 && host) host.after = lead;
  else if (lead.length > 0 && fmt.descend.has(node.type) && items.length > 0) {
    // A descend node whose only non-token children are comments
    // (a CSS `{ /* empty */ }`) has no named host. Park the comments
    // on the first token so `indent` can flush them inside the
    // brackets; prepending them as dangling would move them outside
    // the node and fail gate 3.
    items[0].after = lead;
    lead = [];
  }
  // A file that is nothing but comments is still a file.
  const trailingBlanks = Math.max(newlinesBetween(fmt.bytes, shallowEnd, node.end) - 1, 0);
  return {
    items,
    dangling: lead.length > 0 && !host ? lead : [],
    trailingBlanks,
  };
}

const decorated = (item) =>
  item.lead.length > 0 || item.suffix.length > 0 || item.after.length > 0;

function decorate(fmt, item, inner) {
  if (item.lead.length === 0 && item.suffix.length === 0) return inner;
  let parts = [];
  // A comment leading a suite belongs on the first line *inside* it.
  const sink = fmt.descend.has(item.node.type);
  item.lead.forEach((comment, i) => {
    if (sink) parts.push(hard);
    if (i > 0 && comment.blanks > 0) parts.push(hard);
    parts.push(text(comment.text));
    if (!sink) parts.push(hard);
  });
  if (!sink) {
    for (let i = 0; i < Math.min(item.gap, fmt.blankCap); i++) parts.push(hard);
  }
  if (sink && parts.length > 0) parts = [indent(fmt.indentUnit, concat(parts))];
  parts.push(inner);
  const gap = " ".repeat(fmt.commentGap);
  const commentCells =
    fmt.pkg.comment_cells !== CELLS_OFF && !CELL_CLOSERS.has(item.node.type);
  for (const s of item.suffix) {
    parts.push(suffix(commentCells ? concat([cell, text(s)]) : text(`${gap}${s}`)));
  }
  parts.push(breakParent);
  return concat(parts);
}

function afterDocs(fmt, comments) {
  if (comments.length === 0) return nil;
  const parts = [];
  for (const comment of comments) {
    parts.push(hard);
    for (let i = 0; i < Math.min(comment.blanks, fmt.blankCap); i++) parts.push(hard);
    parts.push(text(comment.text));
  }
  parts.push(breakParent);
  return concat(parts);
}

// ---------------------------------------------------------------- evaluation

// Rightmost spine only: a gap after a subtree that merely contains the
// spelling belongs to a later sibling, not to the token.
function endsWithLeafText(node, spellings) {
  const kids = node.children ?? [];
  if (kids.length > 0) return endsWithLeafText(kids[kids.length - 1], spellings);
  return node.text !== undefined && spellings.includes(node.text);
}

function selectorMatches(fmt, node, sel) {
  if (sel.field !== undefined) return node.field === sel.field;
  if (sel.type !== undefined) return node.type === sel.type;
  if (sel.named) return !fmt.tokens.has(node.type);
  return true;
}

function pathHasText(fmt, node, path, spellings, depth = 0) {
  if (depth === path.length) {
    return node.text !== undefined && spellings.includes(node.text);
  }
  return (node.children ?? []).some(
    (child) => selectorMatches(fmt, child, path[depth])
      && pathHasText(fmt, child, path, spellings, depth + 1),
  );
}

function pathHasMultiline(fmt, node, path, depth = 0) {
  if (depth === path.length) {
    return node.text !== undefined && /[\r\n]/.test(node.text);
  }
  return (node.children ?? []).some(
    (child) => selectorMatches(fmt, child, path[depth])
      && pathHasMultiline(fmt, child, path, depth + 1),
  );
}

function parseSelector(raw) {
  if (typeof raw !== "string") throw new Refusal(`selector must be a string, got ${raw}`);
  if (raw.startsWith("f:")) return { field: raw.slice(2) };
  if (raw.startsWith("t:")) return { type: raw.slice(2) };
  if (raw === "named") return { named: true };
  if (raw === "*") return { any: true };
  throw new Refusal(`unknown selector \`${raw}\``);
}

class Ctx {
  constructor(fmt, node) {
    // A declaration cannot hide stale text, overlapping ranges or descendants.
    // Pay for the subtree check only where trivia is actually consumed.
    if ((node.children ?? []).some((child) => whitespaceNode(fmt, child))) {
      checkSource(fmt, node, "whitespace_nodes");
    }
    this.fmt = fmt;
    this.node = node;
    const split = splitChildren(fmt, node);
    this.items = split.items;
    this.dangling = split.dangling;
    this.cursor = 0;
    this.pendingAfter = [];
    this.trailingBlanks = split.trailingBlanks;
  }

  flushAfter() {
    const comments = this.pendingAfter;
    this.pendingAfter = [];
    return afterDocs(this.fmt, comments);
  }

  flushBeforeToken() {
    if (this.pendingAfter.length === 0) return nil;
    return concat([this.flushAfter(), hard]);
  }

  matches(at, sel) {
    const item = this.items[at];
    if (!item) return false;
    if (sel.field !== undefined) return item.node.field === sel.field;
    if (sel.type !== undefined) return item.node.type === sel.type;
    if (sel.named) return !this.fmt.tokens.has(item.node.type);
    return true;
  }

  refuse(what) {
    const at = this.items[this.cursor];
    const found = at ? `\`${at.node.type}\`` : "end of children";
    return new Refusal(`rule for \`${this.node.type}\` wants ${what} but found ${found}`);
  }

  blanks() {
    const item = this.items[this.cursor];
    return item ? item.blanks : 0;
  }

  /** The separator in `each` runs *between* items and `blanks` reads the
   *  item at the cursor (the following one). A listed type on either side
   *  of the gap must open it — `def f` followed by `x = 1` needs the
   *  blanks too. */
  forcesBlank(kinds) {
    if (!kinds || kinds.length === 0 || this.cursor === 0) return false;
    const next = this.items[this.cursor];
    if (!next) return false;
    const prev = this.items[this.cursor - 1];
    return kinds.includes(prev.node.type) || kinds.includes(next.node.type);
  }

  /** Blank lines the previous item's own output already carried.
   *
   *  `blanks()` measures the gap *between* two nodes, so a node whose range
   *  ends after the blank line that follows it makes that gap read zero -- and
   *  the separator then adds a blank the output already had. Markdown's
   *  `indented_code_block` is the case: its range swallows the blank that
   *  terminates it, so every reformat added another one and the file grew
   *  without bound. `gap_owner` is the same measurement error in the other
   *  direction (FINDINGS 30); this is the half where the gap reads short
   *  because the node ate it.
   *
   *  Declared, never inferred. Subtracting whenever a node's *source* ends in
   *  blank lines would be wrong for any rule that reconstructs rather than
   *  slices, since that rule never emitted them.
   *
   *  A line holding only spaces or tabs is blank, so the count reads through
   *  them. And when the range stops partway into a line of whitespace with
   *  the next item on that same line, the node owns the next item's indent:
   *  a markdown paragraph outdented by less than a list item's content, after
   *  an unclosed fence. Any line break there would turn the indent into a
   *  blank line of the node, so every blank counts as spent. */
  blanksAlreadySpent() {
    if (this.cursor === 0 || this.fmt.blankOwner.size === 0) return 0;
    const prev = this.items[this.cursor - 1].node;
    // The blank belongs to whichever node's range ends where this one does --
    // a listed block deep inside a `list_item` ate it just as surely as one at
    // this level, and every node on that last-child spine shares the byte.
    let owner = null;
    for (let node = prev; node; ) {
      if (this.fmt.blankOwner.has(node.type)) { owner = node; break; }
      const kids = node.children;
      node = kids && kids.length > 0 && kids[kids.length - 1].end === prev.end
        ? kids[kids.length - 1]
        : null;
    }
    if (owner === null) return 0;
    const bytes = this.fmt.bytes;
    const horiz = (b) => b === 0x20 || b === 0x09;
    let at = prev.end - 1;
    while (at >= prev.start && horiz(bytes[at])) at--;
    const next = this.items[this.cursor].node;
    if (at < prev.end - 1 && at >= prev.start && bytes[at] === 0x0a &&
        newlinesBetween(bytes, prev.end, next.start) === 0) {
      return Infinity;
    }
    let newlines = 0;
    for (; at >= prev.start; at--) {
      const byte = bytes[at];
      if (byte === 0x0a) newlines++;
      else if (byte !== 0x0d && !horiz(byte)) break;
    }
    return Math.max(newlines - 1, 0);
  }

  keepsGap(spellings) {
    if (!spellings || spellings.length === 0 || this.cursor === 0) return false;
    return endsWithLeafText(this.items[this.cursor - 1].node, spellings);
  }

  /** Predicates describe the node, not the cursor: count over every child. */
  tally(sel) {
    let n = 0;
    for (let i = 0; i < this.items.length; i++) if (this.matches(i, sel)) n++;
    return n;
  }

  /** Vacuous: no `sel` child means every one of them has a listed type. */
  allKinds(sel, kinds) {
    for (let i = 0; i < this.items.length; i++) {
      if (!this.matches(i, sel)) continue;
      if (!kinds.includes(this.items[i].node.type)) return false;
    }
    return true;
  }

  eval(expr) {
    if (!Array.isArray(expr)) throw new Refusal(`expression must be an array, got ${expr}`);
    const [op, ...rest] = expr;
    switch (op) {
      case undefined:
        return nil;
      case "seq":
        return concat(rest.map((e) => this.eval(e)));
      case "group": {
        const { max, ignoreSuffix, body } = takeGroupOptions(rest);
        return group(concat(body.map((e) => this.eval(e))), max, ignoreSuffix);
      }
      case "indent":
        return indent(
          this.fmt.indentUnit,
          concat([...rest.map((e) => this.eval(e)), this.flushAfter()]),
        );
      case "prefix":
        return this.prefix(
          parseSelector(rest[0]),
          typeof rest[1] === "string" ? rest[1] : "source",
          rest.slice(typeof rest[1] === "string" ? 2 : 1),
        );
      case "line":
        return line;
      case "soft":
        return soft;
      case "hard":
        return hard;
      case "sp":
        return text(" ");
      case "srcline":
        return this.srcBreak(text(" "));
      case "srcsoft":
        return this.srcBreak(nil);
      case "srcgap":
        return this.srcGap();
      case "cell":
        return cell;
      case "cellblock":
        return concat([cellBreak, ...rest.map((e) => this.eval(e)), cellBreak]);
      case "srcbreak":
        return this.srcBreak(line);
      case "srctrail":
        return this.srctrail(rest[0]);
      case "drop":
        return this.drop(rest[0]);
      case "discard":
        return this.discard(parseSelector(rest[0]));
      case "child":
        return this.child(parseSelector(rest[0]));
      case "each":
        return this.each(parseSelector(rest[0]), rest[1]);
      case "fill":
        return this.fill(parseSelector(rest[0]), rest[1]);
      case "tok":
        return this.tok(rest[0]);
      case "verbatim":
        return this.verbatim();
      case "table":
        return this.table();
      case "opt":
        return this.matches(this.cursor, parseSelector(rest[0])) ? this.eval(rest[1]) : nil;
      case "repeat": {
        // The last pass, which takes nothing, prints like any other, so a
        // comment it flushed is kept.
        const parts = [];
        let before;
        do {
          before = this.cursor;
          parts.push(this.eval(rest[0]));
        } while (this.cursor !== before);
        return concat(parts);
      }
      case "trail":
        return this.trail(rest[0], parseSelector(rest[1]), rest[2] !== false);
      case "paren":
        return this.paren(typeof rest[0] === "boolean" ? rest.slice(1) : rest, rest[0] === true);
      case "autoparen":
        return this.autoparen(parseSelector(rest[0]));
      case "when":
        return this.eval(this.test(rest[0]) ? rest[1] : rest[2]);
      case "flatten":
        return this.flatten(rest[0], rest[1]);
      case "blank": {
        const cap = rest[0];
        const around = rest[1];
        const keepAfter = rest[2];
        if (around !== undefined && !Array.isArray(around)) {
          throw new Refusal(`expected a list of node types, got ${around}`);
        }
        const keep = this.keepsGap(keepAfter);
        if (this.cursor === this.items.length) {
          if (keep && this.node.end === this.fmt.bytes.length) {
            this.fmt.semanticEof = true;
          }
          const blanks = keep ? this.trailingBlanks : Math.min(this.trailingBlanks, cap);
          return concat([
            this.flushAfter(),
            ...Array.from({ length: blanks }, () => hard),
          ]);
        }
        const n = keep
          ? this.blanks()
          : this.forcesBlank(around) ? cap : Math.min(this.blanks(), cap);
        const spent = Math.max(n - this.blanksAlreadySpent(), 0);
        return concat(Array.from({ length: spent }, () => hard));
      }
      default:
        throw new Refusal(`unknown opcode \`${op}\``);
    }
  }

  test(pred) {
    if (!Array.isArray(pred)) throw new Refusal(`predicate must be an array, got ${pred}`);
    const [op, raw, childRaw, childN] = pred;
    if (op === "count") return this.tally(parseSelector(raw)) === childRaw;
    if (op === "child-count") {
      const parent = parseSelector(raw);
      const child = parseSelector(childRaw);
      let count = 0;
      for (const item of this.items) {
        if (!selectorMatches(this.fmt, item.node, parent)) continue;
        for (const node of item.node.children ?? []) {
          if (selectorMatches(this.fmt, node, child)) count++;
        }
      }
      return count === childN;
    }
    if (op === "all") return this.allKinds(parseSelector(raw), childRaw);
    if (op === "text") {
      return pathHasText(this.fmt, this.node, raw.map(parseSelector), childRaw);
    }
    if (op === "multiline") {
      return pathHasMultiline(this.fmt, this.node, raw.map(parseSelector));
    }
    if (op === "source-multiline") {
      const source = this.fmt.bytes.subarray(this.node.start, this.node.end);
      return source.includes(0x0a) || source.includes(0x0d);
    }
    throw new Refusal(`unknown predicate \`${op}\``);
  }

  take(sel, what) {
    if (!this.matches(this.cursor, sel)) throw this.refuse(what);
    return this.cursor++;
  }

  child(sel) {
    const flushed = this.flushAfter();
    const at = this.take(sel, `a child matching ${JSON.stringify(sel)}`);
    const item = this.items[at];
    const after = item.after;
    item.after = [];
    const decoratedItem = decorate(this.fmt, item, this.fmt.node(item.node));
    this.pendingAfter = after;
    return concat([flushed, decoratedItem]);
  }

  tok(want) {
    const flushed = this.flushBeforeToken();
    const item = this.items[this.cursor];
    if (!item || item.node.text !== want) throw this.refuse(`the token \`${want}\``);
    this.cursor++;
    const after = item.after;
    item.after = [];
    this.pendingAfter = after;
    return concat([flushed, decorate(this.fmt, item, text(want))]);
  }

  verbatim() {
    if (this.cursor !== 0) {
      throw this.refuse("to be the whole rule (`verbatim` takes every child)");
    }
    if (this.items.some(decorated)) throw this.refuse("no comments inside an opaque node");
    checkSource(this.fmt, this.node, "verbatim");
    this.cursor = this.items.length;
    return this.fmt.slice(this.node);
  }


  /** The whole node as an aligned pipe table.
   *
   *  The one rule that *rewrites* rather than lays out: a ruler's dashes are
   *  a function of the column width, not of the author, so `:-` has to grow
   *  into `:-----`. `["each", "named", ["hard"]]` -- what this replaces --
   *  could print the rows but could neither pad them nor do that.
   *
   *  Nothing here names a markdown node type. A row is a named child, a cell
   *  a named grandchild, and the ruler the row whose cells are all dashes.
   *  Tokens between rows are a container's per-line marker (`> ` in a block
   *  quote) and belong in front of the row that follows.
   *
   *  Widths floor at 3 so the narrowest ruler still reads as one, and the
   *  ruler row never counts toward them. Ragged input stays ragged: a short
   *  row stops, a long one keeps its extra cells unpadded. */
  table() {
    if (this.cursor !== 0) {
      throw this.refuse("to be the whole rule (`table` takes every child)");
    }
    if (this.items.some(decorated)) throw this.refuse("no comments inside a table");
    this.cursor = this.items.length;

    const rows = [];
    let lead = "";
    for (const item of this.items) {
      const node = item.node;
      if (this.fmt.tokens.has(node.type)) {
        lead += this.fmt.sliceText(node);
        continue;
      }
      const cells = [];
      for (const child of node.children ?? []) {
        if (this.fmt.tokens.has(child.type)) continue;
        // A cell is emitted as its own source, so an `ERROR` here would be
        // re-emitted as a cell: for `` `||` `` the grammar splits the code
        // span and leaves a bare `|` behind, which comes back as another
        // column and never settles. Cells do not pass through `nodeCurrent`,
        // which refuses these elsewhere.
        if (child.type === "ERROR" || child.missing) {
          throw new Refusal(
            `\`${this.node.type}\` has an ${child.missing ? "incomplete" : "unparsed"} ` +
              `cell at byte ${child.start}, so its columns cannot be measured`,
          );
        }
        cells.push(this.fmt.sliceText(child).trim());
      }
      rows.push({ lead, cells });
      lead = "";
    }

    const ruler = rows.findIndex((row) => row.cells.length > 0 && row.cells.every((c) => RULER.test(c)));
    const align = ruler < 0
      ? []
      : rows[ruler].cells.map((c) => `${c.startsWith(":") ? ":" : ""}-${c.endsWith(":") ? ":" : ""}`);
    const cols = [];
    rows.forEach((row, r) => {
      if (r === ruler) return;
      row.cells.forEach((cell, c) => {
        cols[c] = Math.max(cols[c] ?? 3, width(cell));
      });
    });

    const parts = [];
    // A row lead is the host container's own per-line continuation, and it is
    // collected only to be checked: inside a `prefix` scope the Doc indent
    // already supplies that text on every line the table emits, and re-emitting
    // it here doubles the marker (`> >` for a quoted table). Outside a
    // container a table has no continuation children at all.
    rows.forEach((row, r) => {
      if (r > 0) parts.push(hard);
      const line = ["|"];
      row.cells.forEach((cell, c) => {
        const w = cols[c] ?? Math.max(width(cell), 3);
        line.push(" ", r === ruler ? tableRule(w, align[c]) : tableCell(cell, w, align[c] ?? "-"), " |");
      });
      parts.push(text(line.join("")));
    });
    parts.push(hard);
    return concat(parts);
  }

  /** The trailing-separator policy: adopt a separator the source already has,
   *  or add one when the enclosing group breaks and `sel` picks out a real
   *  list. `pin` is black's magic trailing comma. It is the only reason a
   *  consumed separator forces the group open; the separator itself is still
   *  an `IfBreak`, so a group that stays flat does not print it. */
  trail(sep, sel, pin) {
    const optional = ifBreak(text(sep), nil);
    const item = this.items[this.cursor];
    if (!item || item.node.text !== sep) {
      // `trail_min` is the smallest tally that still gains a separator.
      // 2 matches black; 1 matches rustfmt and prettier.
      return this.tally(sel) >= this.fmt.pkg.trail_min ? optional : nil;
    }
    this.cursor++;
    const adopted = decorate(this.fmt, item, optional);
    return pin ? concat([adopted, breakParent]) : adopted;
  }

  /** A break that mirrors the source's line structure rather than the group's
   *  fit: `flat` when the source put the next item on the same line, a hard
   *  break when it did not. */
  srcBreak(flat) {
    const item = this.items[this.cursor];
    return item && item.lineBreak ? hard : flat;
  }

  srcGap() {
    const previous = this.items[this.cursor - 1];
    const next = this.items[this.cursor];
    const from = previous?.node.end ?? this.node.start;
    const to = next?.node.start ?? this.node.end;
    if (from > to) throw this.refuse("a valid source gap");
    const bytes = this.fmt.bytes.subarray(from, to);
    for (const byte of bytes) {
      // Tab, LF, FF, CR, space -- the HTML spec's ASCII whitespace, which is
      // also what Rust's `u8::is_ascii_whitespace` accepts. Vertical tab
      // (0x0b) is deliberately absent from both: HTML does not treat it as
      // whitespace, so a gap containing one is a refusal, not a gap.
      if (byte !== 0x09 && byte !== 0x0a
          && byte !== 0x0c && byte !== 0x0d && byte !== 0x20) {
        throw this.refuse("only whitespace in a `srcgap`");
      }
    }
    if (bytes.length === 0) return nil;
    if (bytes.includes(0x0a) || bytes.includes(0x0d)) return hard;
    return ifBreak(hard, text(this.fmt.decoder.decode(bytes)));
  }

  /** Consume a redundant token without emitting it -- the only sanctioned
   *  deletion, and the mirror of the linearity invariant that forbids
   *  inventing token text (FINDINGS 13). Absent is fine: a package says
   *  "drop this if it is here", the way rustfmt drops a leading `|`.
   *
   *  Two refusals guard it, because gate 3 alone has been caught out. The
   *  token must be declared punctuation -- dropping a named node would delete
   *  meaning, not spelling -- and it must carry no comment, since a dropped
   *  token takes its trivia with it. */
  /** Indent the body by the selected child's source text, consuming it, so a
   *  host continuation marker survives onto lines an injected guest invents
   *  (FINDINGS 24). Zero matches is an empty prefix consuming nothing. */
  prefix(sel, mode, body) {
    let sourceUnit = "";
    if (this.matches(this.cursor, sel)) {
      const item = this.items[this.cursor];
      if (decorated(item)) throw this.refuse("no comment on the marker a `prefix` consumes");
      const node = item.node;
      if (node.children !== undefined && node.children.length > 0) {
        throw this.refuse("a leaf as the marker a `prefix` consumes");
      }
      if (node.end > this.fmt.bytes.length) {
        throw new Refusal(`\`${node.type}\` runs past the source`);
      }
      sourceUnit = this.fmt.decoder.decode(this.fmt.bytes.subarray(node.start, node.end));
      if (sourceUnit.includes("\n") || sourceUnit.includes("\r")) {
        throw this.refuse("a single-line marker for `prefix`");
      }
      this.cursor++;
    }
    const unit = mode === "spaces" ? " ".repeat(width(sourceUnit)) : sourceUnit;
    const blank = mode === "marker" ? sourceUnit.trimEnd() : undefined;
    const indented = prefixIndent(
      unit,
      blank,
      concat([...body.map((e) => this.eval(e)), this.flushAfter()]),
    );
    return mode === "source" ? indented : concat([text(sourceUnit), indented]);
  }

  discard(sel) {
    if (!this.matches(this.cursor, sel)) throw this.refuse(`a child matching ${JSON.stringify(sel)}`);
    const item = this.items[this.cursor++];
    if (decorated(item)) throw this.refuse("no comment on a child `discard` consumes");
    checkSource(this.fmt, item.node, "discard");
    return nil;
  }

  drop(want) {
    const item = this.items[this.cursor];
    if (!item || item.node.text !== want) return nil;
    if (!this.fmt.tokens.has(item.node.type)) {
      throw this.refuse(`\`drop\` of \`${want}\`, which is not declared punctuation`);
    }
    if (decorated(item)) throw this.refuse(`no comment on a dropped \`${want}\``);
    this.cursor++;
    return nil;
  }

  /** The trailing-separator policy for a source-driven list: adopt a separator
   *  the source has, and emit it only when the following token sits on a fresh
   *  line. gofmt strips a single-line literal's trailing comma and keeps a
   *  broken literal's. */
  srctrail(sep) {
    const at = this.cursor;
    const item = this.items[at];
    const present = item && item.node.text === sep;
    if (present) this.cursor++;
    const next = this.items[this.cursor];
    if (!(next && next.lineBreak)) {
      if (present && decorated(item)) {
        throw this.refuse("no comment on a stripped trailing separator");
      }
      return nil;
    }
    return present ? decorate(this.fmt, item, text(sep)) : text(sep);
  }

  /** The balanced-paren policy: adopt the pair the source already has, or add
   *  one when the region breaks. */
  paren(body, always = false) {
    const last = this.items.length - 1;
    const opener = this.cursor;
    const adopt =
      opener + 1 < this.items.length &&
      this.items[opener].node.text === "(" &&
      this.items[last].node.text === ")";

    let open;
    if (adopt) {
      open = this.tok("(");
    } else if (always) {
      open = text("(");
    } else {
      open = ifBreak(text("("), nil);
    }
    const inner = body.map((e) => this.eval(e));
    // Keep a comment before the adopted closer inside the region's indent,
    // then let tok enforce the ordinary token boundary.
    if (adopt) inner.push(this.flushAfter());
    let close;
    if (adopt) {
      if (this.cursor !== last) throw this.refuse("the closing `)` of the region it wraps");
      close = this.tok(")");
    } else if (always) {
      close = text(")");
    } else {
      close = ifBreak(text(")"), nil);
    }
    return group(concat([open, indent(this.fmt.indentUnit, concat([soft, ...inner])), soft, close]));
  }

  /** Format a child, adding optional parentheses if its type is one the
   *  package lists as needing them to break. */
  autoparen(sel) {
    if (!this.matches(this.cursor, sel)) throw this.refuse(`a child matching ${JSON.stringify(sel)}`);
    const wrap = this.fmt.optionalParens.has(this.items[this.cursor].node.type);
    const inner = this.child(sel);
    if (!wrap) return inner;
    return group(
      concat([ifBreak(text("("), nil), indent(this.fmt.indentUnit, concat([soft, inner])), soft, ifBreak(text(")"), nil)]),
    );
  }

  each(sel, sep) {
    const parts = [];
    while (this.matches(this.cursor, sel)) {
      parts.push(this.child(sel));
      let next = -1;
      for (let i = this.cursor; i < this.items.length; i++) {
        if (this.matches(i, sel)) {
          next = i;
          break;
        }
      }
      if (next < 0) break;
      parts.push(this.eval(sep));
      if (this.cursor !== next) {
        throw this.refuse("its separator to take the children between items");
      }
    }
    return concat(parts);
  }

  fill(sel, sep) {
    const parts = [];
    while (this.matches(this.cursor, sel)) {
      parts.push(this.child(sel));
      let next = -1;
      for (let i = this.cursor; i < this.items.length; i++) {
        if (this.matches(i, sel)) {
          next = i;
          break;
        }
      }
      if (next < 0) break;
      parts.push(this.eval(sep));
      if (this.cursor !== next) {
        throw this.refuse("its separator to take the children between items");
      }
    }
    return fillDoc(parts);
  }

  /** Collect a left-nested run of same-type, same-tightness operators into one
   *  flat list, so the whole chain breaks together instead of staircasing.
   *  This is the opcode a per-node fold cannot do without. */
  flatten(kind, sep) {
    const fields = this.fmt.flatten;
    const fielded = (this.node.children ?? []).some((c) => c.field != null);
    const left = fielded ? { field: fields.left } : { named: true };
    const right = fielded ? { field: fields.right } : { named: true };

    const spine = [];
    for (let cur = this.node; ; ) {
      const kids = cur.children ?? [];
      const next = fielded
        ? kids.find((c) => c.field === fields.left)
        : kids.find((c) => !this.fmt.comments.has(c.type));
      if (!next || next.type !== kind || this.fmt.tightness(cur) !== this.fmt.tightness(next)) {
        break;
      }
      spine.push(next);
      cur = next;
    }
    const inner = spine.map((n) => new Ctx(this.fmt, n));

    const parts = [];
    let outerSkipped;
    const skippedComments = Array(inner.length).fill(undefined);
    if (inner.length === 0) {
      parts.push(this.child(left));
    } else {
      parts.push(inner[inner.length - 1].child(left));
      outerSkipped = this.skip(left);
      for (let i = 0; i < inner.length - 1; i++) skippedComments[i] = inner[i].skip(left);
    }
    for (let i = inner.length - 1; i >= 0; i--) {
      if (skippedComments[i] !== undefined) parts.push(skippedComments[i]);
      parts.push(inner[i].eval(sep), inner[i].child(right));
    }
    if (outerSkipped !== undefined) parts.push(outerSkipped);
    parts.push(this.eval(sep), this.child(right));

    for (const ctx of inner) {
      parts.push(ctx.flushAfter());
      if (ctx.cursor !== ctx.items.length) {
        throw new Refusal(`flattened \`${ctx.node.type}\` left a child unconsumed`);
      }
    }
    return concat(parts);
  }

  /** Step over a child the chain emits elsewhere. Leading comments still
   *  refuse — those belong on the inner context — but a suffix or after
   *  comment on the skipped node is returned so flatten can emit it after
   *  the nested chain. */
  skip(sel) {
    const at = this.take(sel, "the left operand of a chain");
    const item = this.items[at];
    if (item.lead.length > 0) {
      throw this.refuse("no leading comment on an operand of a flattened chain");
    }
    const suffixParts = [];
    const gap = " ".repeat(this.fmt.commentGap);
    for (const s of item.suffix) suffixParts.push(suffix(text(`${gap}${s}`)));
    if (item.suffix.length > 0) suffixParts.push(breakParent);
    item.suffix = [];
    const after = item.after;
    item.after = [];
    suffixParts.push(afterDocs(this.fmt, after));
    return concat(suffixParts);
  }
}

/** A declared source partition covers `[start, end)` with non-empty, abutting
 *  children. `checkSource` still runs: the declaration cannot weaken it. */
function checkSourcePartition(fmt, node) {
  checkSource(fmt, node, "source_partitions");
  const fail = (why) => {
    throw new Refusal(`source_partitions \`${node.type}\` ${why}`);
  };
  const kids = node.children ?? [];
  if (kids.length === 0) {
    if (node.start !== node.end) fail("has no children but a non-empty range");
    return;
  }
  let expect = node.start;
  for (let i = 0; i < kids.length; i++) {
    const child = kids[i];
    if (child.start >= child.end) fail("has a zero-width child");
    if (child.start !== expect) {
      fail(i === 0 ? "has a leading gap" : "has an interior gap");
    }
    expect = child.end;
  }
  if (expect !== node.end) fail("has a trailing gap");
}

/** `verbatim` is the one opcode that emits source bytes nobody compared
 *  against the tree. Every other path reaches text through a real child, so
 *  the linearity invariant protects it; this walk is the equivalent for a
 *  node whose offsets may be stale. */
function checkSource(fmt, node, operation) {
  const root = node.type;
  const fail = (why) => new Refusal(`${operation} \`${root}\` ${why}`);
  const walk = (n, parent) => {
    if (n.start > n.end) throw fail("has inverted range");
    if (parent == null) {
      if (n.end > fmt.bytes.length) throw fail("runs past the source");
    } else if (n.start < parent.start || n.end > parent.end) {
      throw fail("has a descendant outside its parent");
    }
    if (n.text !== undefined) {
      const got = fmt.bytes.subarray(n.start, n.end);
      const want = new TextEncoder().encode(n.text);
      if (got.length !== want.length || !got.every((b, i) => b === want[i])) {
        throw fail("has a leaf whose text does not match the source");
      }
    }
    const kids = n.children ?? [];
    let prevEnd;
    for (const child of kids) {
      if (prevEnd !== undefined && prevEnd > child.start) {
        throw fail("has overlapping siblings");
      }
      prevEnd = child.end;
      walk(child, n);
    }
  };
  walk(node, null);
}

function packageFor(language, packages) {
  const pkg = packages.get(language);
  if (pkg === undefined) throw new Refusal(`no package for language \`${language}\``);
  return pkg;
}

class Formatter {
  constructor(packages, language, bytes, decoder) {
    this.pkg = loadPackage(packageFor(language, packages));
    this.packages = packages;
    this.bytes = bytes;
    this.decoder = decoder;
    this.tokens = new Set(this.pkg.tokens ?? []);
    this.comments = new Set(this.pkg.comments ?? []);
    this.descend = new Set(this.pkg.descend ?? []);
    this.gapOwner = new Map(
      Object.entries(this.pkg.gap_owner ?? {}).map(([parent, kinds]) => [parent, new Set(kinds)]),
    );
    this.blankOwner = new Set(this.pkg.blank_owner ?? []);
    this.commentBefore = new Set(this.pkg.comment_before ?? []);
    this.whitespaceNodes = new Set(this.pkg.whitespace_nodes ?? []);
    this.sourcePartitions = new Set(this.pkg.source_partitions ?? []);
    this.optionalParens = new Set(this.pkg.optional_parens ?? []);
    this.precedence = this.pkg.precedence ?? {};
    this.commentGap = this.pkg.comment_gap;
    this.blankCap = this.pkg.blank_cap;
    this.flatten = this.pkg.flatten_fields;
    this.semanticEof = false;
    this.indentUnit = this.pkg.tab_indent ? "\t" : " ".repeat(this.pkg.indent ?? 0);
  }

  tightness(node) {
    const kids = node.children ?? [];
    const op = kids.find((c) => c.field === this.flatten.operator)
      ?? kids.find((c) => this.tokens.has(c.type));
    return (op && this.precedence[op.text]) ?? 0;
  }

  sliceText(node) {
    return this.decoder.decode(this.bytes.subarray(node.start, node.end));
  }

  slice(node) {
    return text(this.sliceText(node));
  }

  node(node) {
    if (node.language !== undefined) {
      // Structure without layout: the guest parse is spliced so readers can
      // see it, but the region's bytes are the host's to keep. The same source
      // check `verbatim` makes, for the same reason -- a stale offset must
      // refuse rather than emit the wrong bytes.
      if (node.opaque === true) {
        checkSource(this, node, "opaque");
        return this.slice(node);
      }
      return new Formatter(this.packages, node.language, this.bytes, this.decoder).nodeCurrent(node);
    }
    return this.nodeCurrent(node);
  }

  nodeCurrent(node) {
    if (this.sourcePartitions.has(node.type)) checkSourcePartition(this, node);
    if (node.text !== undefined) {
      // A rule that takes any child would print these like a real leaf.
      if (node.missing || node.type === "ERROR") {
        throw new Refusal(
          `syntax error at byte ${node.start}: ` +
            (node.missing ? `\`${node.type}\` is missing` : "unparsed text"),
        );
      }
      return text(node.text);
    }
    const rule = this.pkg.rules[node.type];
    if (!rule) throw new Refusal(`package has no rule for node type \`${node.type}\``);
    const ctx = new Ctx(this, node);
    let doc = concat([ctx.eval(rule), ctx.flushAfter()]);
    if (ctx.dangling.length > 0) {
      const parts = [];
      ctx.dangling.forEach((comment, i) => {
        if (i > 0) for (let n = 0; n < Math.min(comment.blanks, this.blankCap); n++) parts.push(hard);
        parts.push(text(comment.text), hard);
      });
      doc = concat([...parts, doc]);
    }
    if (ctx.cursor !== ctx.items.length) {
      throw new Refusal(
        `rule for \`${node.type}\` left child \`${ctx.items[ctx.cursor].node.type}\` unconsumed`,
      );
    }
    return doc;
  }
}

/** Format a corpus tree. Throws `Refusal` rather than guessing. */
function format(tree, packages, cols) {
  const bytes = new TextEncoder().encode(tree.source ?? "");
  validateTree(tree.root, bytes);
  // `ignoreBOM` keeps a leading U+FEFF in a leaf's decoded text, as
  // `ts_doc.mjs`'s `convert()` now does -- otherwise the formatter would drop
  // it from the first leaf of a document that starts with one.
  const fmt = new Formatter(
    packages,
    tree.language,
    bytes,
    new TextDecoder("utf-8", { ignoreBOM: true }),
  );
  const doc = fmt.node(tree.root);
  let out = print(doc, cols, fmt.pkg.tab_stop);
  if (MARKERS.test(out)) {
    // The same characters are legal in source text, where they are content.
    const { cells, inText } = markers(doc);
    if (cells && inText) {
      throw new Refusal(
        "a vertical tab or form feed in the source cannot be told from an alignment marker",
      );
    }
    if (cells) {
      out = alignCells(
        out, fmt.pkg.comment_cells === CELLS_BLOCK, " ".repeat(fmt.commentGap), cols,
      );
    }
  }
  if (fmt.semanticEof) {
    const suffix = (tree.source ?? "").match(/(?:\r\n|\r|\n)+$/)?.[0] ?? "";
    return `${out.replace(/[\r\n]+$/, "")}${suffix}`;
  }
  return `${out.replace(/\n+$/, "")}\n`;
}

export { format, Refusal };
