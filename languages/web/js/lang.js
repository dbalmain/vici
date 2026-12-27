// The review pages' language service, on this directory's generated `data/`,
// plus the formatter review cases, which only these pages read.

import { LanguageService } from "../../../lang-js/src/lang.js";

export const languages = new LanguageService(new URL("../data/", import.meta.url));

const divergences = new Map();

/** Every current divergence for one language, both texts and its ledger verdict. */
export async function casesFor(name) {
  if (!divergences.has(name)) {
    const response = await fetch(languages.url(`divergences/${name}.json`));
    if (!response.ok) throw new Error(`divergences/${name}.json: ${response.status} ${response.statusText}`);
    divergences.set(name, await response.json());
  }
  return divergences.get(name);
}
