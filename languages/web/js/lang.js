// The review pages' view of the language runtime: the adapter in
// `lang-js/src/lang.js`, pointed at this directory's generated `data/`, plus
// the formatter review cases, which only these pages read.

import { dataUrl, setDataUrl } from "../../../lang-js/src/lang.js";

setDataUrl(new URL("../data/", import.meta.url));

export * from "../../../lang-js/src/lang.js";

const divergences = new Map();

/** Every current divergence for one language, both texts and its ledger verdict. */
export async function casesFor(name) {
  if (!divergences.has(name)) {
    const response = await fetch(dataUrl(`divergences/${name}.json`));
    if (!response.ok) throw new Error(`divergences/${name}.json: ${response.status} ${response.statusText}`);
    divergences.set(name, await response.json());
  }
  return divergences.get(name);
}
