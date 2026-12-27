import type { Span, Tree } from "./tree.js";

export { Refusal } from "./index.js";

/** Read a language's highlight package. Throws a `Refusal` for one it can't. */
export function loadPackage(raw: unknown): object;

/** What to paint, in document order. `packages` holds what `loadPackage` returned, by language. */
export function highlight(tree: Tree, packages: ReadonlyMap<string, object>): Span[];
