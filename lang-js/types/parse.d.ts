import type { Node, Tree } from "./tree.js";

/** Thrown when a parse table uses a feature this parser does not implement. */
export class Unsupported extends Error {}

/** Parse UTF-8 `source` with one language's table. */
export function parseRoot(blob: object, source: Uint8Array): Node;

/** The same, and whether the parser had to recover from an error anywhere. */
export function parseRootWithStatus(blob: object, source: Uint8Array): { root: Node; dirty: boolean };

/** The same, as the document that `format` and `highlight` take. */
export function parseDoc(blob: object, language: string, source: Uint8Array, sourceFile?: string): Tree;
