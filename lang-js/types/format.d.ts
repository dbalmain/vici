import type { Tree } from "./tree.js";

export { Refusal } from "./index.js";

/** Lay out a tree. `packages` holds a formatting package for each of its languages. Throws a `Refusal`. */
export function format(tree: Tree, packages: ReadonlyMap<string, object>, cols: number): string;
