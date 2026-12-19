"use strict";

const FORMAT_PREFIX = "et-highlight/";
const MIN_FORMAT_VERSION = 1;
const MAX_FORMAT_VERSION = 2;

class Refusal extends Error {}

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

/** Unicode code-point order. `Array.prototype.sort` is UTF-16 order. */
function compareCodePoints(left, right) {
  const lc = [...left];
  const rc = [...right];
  const n = Math.min(lc.length, rc.length);
  for (let i = 0; i < n; i++) {
    const order = lc[i].codePointAt(0) - rc[i].codePointAt(0);
    if (order !== 0) return order;
  }
  return lc.length - rc.length;
}

function unknownFormat(found) {
  return `unknown package format \`${found}\`; expected ${expectedFormats()}`;
}

// Canonical spelling only: `et-highlight/01` parses as 1 and must still
// refuse, or a `>= 2` check would accept it.
function parseFormat(format) {
  if (typeof format !== "string" || !format.startsWith(FORMAT_PREFIX)) {
    throw new Refusal(unknownFormat(format));
  }
  const version = Number(format.slice(FORMAT_PREFIX.length));
  if (
    !Number.isSafeInteger(version)
    || formatName(version) !== format
    || version < MIN_FORMAT_VERSION
    || version > MAX_FORMAT_VERSION
  ) {
    throw new Refusal(unknownFormat(format));
  }
  return version;
}

function strings(value, name, required = false) {
  if (value === undefined && !required) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Refusal(`\`${name}\` must be a list of strings`);
  }
  return value;
}

function loadPackage(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Refusal("highlight package must be an object");
  }
  const version = parseFormat(raw.format);

  const scopes = new Set(strings(raw.scopes, "scopes", true));
  for (const scope of scopes) {
    const dot = scope.lastIndexOf(".");
    if (dot !== -1 && !scopes.has(scope.slice(0, dot))) {
      throw new Refusal(
        `dotted scope \`${scope}\` requires prefix \`${scope.slice(0, dot)}\` in \`scopes\``,
      );
    }
  }

  if (raw.leaf !== undefined && (!raw.leaf || typeof raw.leaf !== "object" || Array.isArray(raw.leaf))) {
    throw new Refusal("`leaf` must be an object");
  }
  const leaf = Object.create(null);
  for (const [kind, scope] of Object.entries(raw.leaf || {})) {
    if (typeof scope !== "string") throw new Refusal(`scope for leaf \`${kind}\` must be a string`);
    leaf[kind] = scope;
  }
  for (const [scope, name] of [
    ["keyword", "keyword"],
    ["operator", "operator"],
    ["punctuation", "punctuation"],
  ]) {
    for (const kind of strings(raw[name], name)) leaf[kind] = scope;
  }

  if (
    raw.background !== undefined &&
    (!raw.background || typeof raw.background !== "object" || Array.isArray(raw.background))
  ) {
    throw new Refusal("`background` must be an object");
  }
  const background = Object.create(null);
  for (const [kind, scope] of Object.entries(raw.background || {})) {
    if (typeof scope !== "string") {
      throw new Refusal(`scope for background \`${kind}\` must be a string`);
    }
    background[kind] = scope;
  }

  if (raw.context !== undefined && !Array.isArray(raw.context)) {
    throw new Refusal("`context` must be a list");
  }
  // Both versions refuse a key they do not name. A dropped predicate matches
  // more leaves, so the silence is the bug. `/1` has no `first`.
  const keys = ["parent", "field", "parent_field", "type", "ancestor", "scope"];
  if (version >= 2) keys.push("first");
  const allowed = new Set(keys);
  const context = (raw.context || []).map((source, index) => {
    if (!source || typeof source !== "object" || Array.isArray(source)) {
      throw new Refusal(`context row ${index} must be an object`);
    }
    const unknown = Object.keys(source).filter((key) => !allowed.has(key));
    // Code-point order, matching Rust's UTF-8 byte sort. String `.sort()`
    // compares UTF-16 units, so U+10000 (a surrogate pair) sorts before U+E000.
    unknown.sort(compareCodePoints);
    if (unknown.length > 0) {
      throw new Refusal(`context row ${index}: unknown key \`${unknown[0]}\``);
    }
    if (typeof source.scope !== "string") {
      throw new Refusal(`scope for context row ${index} must be a string`);
    }
    const rule = { scope: source.scope };
    for (const key of keys) {
      if (key === "scope" || key === "first" || source[key] === undefined) continue;
      if (typeof source[key] !== "string") {
        throw new Refusal(`\`${key}\` in context row ${index} must be a string`);
      }
      rule[key] = source[key];
    }
    if (source.first !== undefined) rule.first = firstBytes(source.first, index);
    return rule;
  });

  for (const scope of [
    ...Object.values(leaf),
    ...Object.values(background),
    ...context.map((rule) => rule.scope),
  ]) {
    if (!scopes.has(scope)) throw new Refusal(`emitted scope \`${scope}\` is not in \`scopes\``);
  }
  return { scopes, leaf, background, context };
}

// `value` is the set, one ASCII character per allowed byte. Empty and
// non-ASCII are the whole bound: there is no prefix or pattern to check.
function firstBytes(value, index) {
  if (typeof value !== "string") {
    throw new Refusal(`context row ${index}: \`first\` must be a string of ASCII bytes`);
  }
  if (value.length === 0) {
    throw new Refusal(`context row ${index}: \`first\` must be a non-empty set of ASCII bytes`);
  }
  const bytes = [];
  for (const char of value) {
    if (char.length !== 1 || char.charCodeAt(0) > 127) {
      throw new Refusal(`context row ${index}: \`first\` must contain only ASCII bytes`);
    }
    bytes.push(char.charCodeAt(0));
  }
  return bytes;
}

const EMPTY = {
  leaf: Object.create(null),
  background: Object.create(null),
  context: [],
};

function highlight(tree, packages) {
  const spans = [];
  const bytes =
    typeof tree.source === "string" ? new TextEncoder().encode(tree.source) : new Uint8Array();

  const emit = (start, end, scope) => {
    if (start < end) spans.push({ start, end, scope });
  };

  const matches = (rule, node, parent, ancestors) => {
    if (rule.parent !== undefined && rule.parent !== parent?.type) return false;
    if (rule.field !== undefined && rule.field !== node.field) return false;
    if (rule.parent_field !== undefined && rule.parent_field !== parent?.field) return false;
    if (rule.type !== undefined && rule.type !== node.type) return false;
    if (rule.ancestor !== undefined && !ancestors.some((item) => item.type === rule.ancestor)) {
      return false;
    }
    if (rule.first === undefined) return true;
    // An empty leaf has no first byte. The byte at `start` belongs to whatever follows.
    if (node.start >= node.end || node.start >= bytes.length) return false;
    return rule.first.includes(bytes[node.start]);
  };

  const visit = (node, parent, inheritedPackage, inheritedAncestors) => {
    const boundary = node.language !== undefined;
    const pkg = boundary ? (packages.get(node.language) ?? EMPTY) : inheritedPackage;
    const ancestors = boundary ? [] : inheritedAncestors;
    const children = Array.isArray(node.children) ? node.children : [];
    if (children.length === 0) {
      if (node.type === "ERROR" || node.type === "MISSING") {
        emit(node.start, node.end, "error");
        return;
      }
      const contextual = pkg.context.find((rule) => matches(rule, node, parent, ancestors));
      const scope = contextual?.scope ?? pkg.leaf[node.type] ?? pkg.background[node.type];
      if (scope !== undefined) emit(node.start, node.end, scope);
      return;
    }

    ancestors.push(node);
    for (const child of children) visit(child, node, pkg, ancestors);
    ancestors.pop();

    const backgroundScope = node.type === "ERROR" ? "error" : pkg.background[node.type];
    if (backgroundScope !== undefined && node.start < node.end) {
      const covered = children
        .map((child) => [Math.max(child.start, node.start), Math.min(child.end, node.end)])
        .filter(([start, end]) => start < end)
        .sort((left, right) => left[0] - right[0] || left[1] - right[1]);
      let cursor = node.start;
      for (const [start, end] of covered) {
        emit(cursor, start, backgroundScope);
        cursor = Math.max(cursor, end);
      }
      emit(cursor, node.end, backgroundScope);
    }
  };

  visit(tree.root, undefined, packages.get(tree.language) ?? EMPTY, []);
  spans.sort((left, right) => left.start - right.start || left.end - right.end);
  const merged = [];
  for (const span of spans) {
    const previous = merged[merged.length - 1];
    if (previous && previous.end === span.start && previous.scope === span.scope) {
      previous.end = span.end;
    } else {
      merged.push(span);
    }
  }
  return merged;
}

module.exports = { highlight, loadPackage, Refusal };
