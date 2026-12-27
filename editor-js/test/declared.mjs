// What a hand-written declaration file declares, read with the TypeScript compiler rather
// than by pattern-matching the file, so a declaration that only *looks* right
// cannot satisfy the staleness checks.

import { fileURLToPath } from "node:url";
import ts from "typescript";

/** This package's; `lang-js`'s tests give their own. */
const EDITOR = new URL("../types/index.d.ts", import.meta.url);

/** Parameters a caller must pass: not optional, not defaulted, not rest. */
function required(declaration) {
  return declaration.parameters.filter((p) => !p.questionToken && !p.initializer && !p.dotDotDotToken).length;
}

/** Parameter names in order; a destructured parameter reads as `{}` or `[]`. */
function names(declaration) {
  return declaration.parameters.map((p) =>
    ts.isIdentifier(p.name) ? p.name.text : ts.isObjectBindingPattern(p.name) ? "{}" : "[]",
  );
}

/**
 * The parameter names of a runtime function, method or class constructor,
 * parsed from its source text with the same compiler, so `paramNames(fn)` and
 * `declared().params` compare like with like.
 */
export function paramNames(fn) {
  const source = fn.toString();
  // A method's text (`async formatting(uri, options) {…}`) is only valid
  // inside an object literal; a function's or class's is an expression.
  const isMethod = !/^(async\s+)?(function|class)\b|^(async\s*)?(\(|[\w$]+\s*=>)/.test(source);
  const file = ts.createSourceFile("fn.js", isMethod ? `({ ${source} })` : `(${source})`, ts.ScriptTarget.Latest);
  let found = null;
  const visit = (node) => {
    if (found) return;
    if (
      ts.isConstructorDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node)
    ) {
      found = node;
      return;
    }
    if (ts.isClassExpression(node)) {
      found = node.members.find(ts.isConstructorDeclaration) ?? { parameters: [] };
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return names(found);
}

/**
 * `values`: names the module exports as values (classes, functions,
 * constants) -- the set `src/index.js` must export at runtime.
 * `members`: for each exported class and interface, its declared member
 * names (constructors and index signatures excluded).
 * `arity`: required parameter counts, keyed `name` for an exported function,
 * `Class` for a constructor and `Class#method` for a method -- what the
 * runtime's `Function#length` must equal.
 * `params`: the same keys, with the declared parameter names in order.
 * `unions`: for each exported type alias that is a union of string literals,
 * its members.
 */
export function declared(url = EDITOR) {
  const file = fileURLToPath(url);
  const program = ts.createProgram([file], { noEmit: true, lib: ["lib.es2022.d.ts", "lib.dom.d.ts"] });
  const checker = program.getTypeChecker();
  const module = checker.getSymbolAtLocation(program.getSourceFile(file));
  const values = [];
  const members = {};
  const arity = {};
  const params = {};
  const unions = {};
  for (const symbol of checker.getExportsOfModule(module)) {
    // Re-exported from another file or package, whose own tests hold its shape.
    if (symbol.flags & ts.SymbolFlags.Alias) {
      if (checker.getAliasedSymbol(symbol).flags & ts.SymbolFlags.Value) values.push(symbol.name);
      continue;
    }
    if (symbol.flags & ts.SymbolFlags.Value) values.push(symbol.name);
    if (symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface)) {
      members[symbol.name] = [...symbol.members.keys()].filter((name) => !name.startsWith("__"));
    }
    if (symbol.flags & ts.SymbolFlags.Function) {
      arity[symbol.name] = Math.min(...symbol.declarations.map(required));
      params[symbol.name] = names(symbol.declarations[0]);
    }
    if (symbol.flags & ts.SymbolFlags.Class) {
      for (const [name, member] of symbol.members) {
        const methods = member.declarations.filter(
          (d) => ts.isMethodDeclaration(d) || ts.isConstructorDeclaration(d),
        );
        if (methods.length === 0) continue;
        const key = name === "__constructor" ? symbol.name : `${symbol.name}#${name}`;
        arity[key] = Math.min(...methods.map(required));
        params[key] = names(methods[0]);
      }
    }
    if (symbol.flags & ts.SymbolFlags.TypeAlias) {
      const type = checker.getDeclaredTypeOfSymbol(symbol);
      if (type.isUnion() && type.types.every((t) => t.isStringLiteral())) {
        unions[symbol.name] = type.types.map((t) => t.value).sort();
      }
    }
  }
  return { values: values.sort(), members, arity, params, unions };
}
