// Puts a draw's nodes in the view, keeping last draw's wherever it can.

/**
 * Resolve a draw's plan against `parent`'s current children and put the
 * result in place. Each plan entry is `{ slot, node }` (a caret node, built)
 * or `{ slot, key, make }`; `seen` maps each child to the `{ slot, key }` it
 * was drawn for. Returns the map for the next draw.
 *
 * The slot says what a node draws, raw or rendered, so the two lists are
 * aligned by slot: the longest run of equal slots at the start, then at the
 * end, pairs those children, and what is left in the middle is paired index
 * for index when its lengths agree -- every cursor move, and every edit that
 * keeps the block count. A pair reuses the old node only when both are
 * rendered with the same key (text and colours); anything unpaired is built
 * fresh. So an edit rebuilds only the blocks between its first and last
 * change, however many, and no node is handed to a different occurrence of
 * the same text.
 */
export function place(parent, plan, seen) {
  const old = [...parent.childNodes];
  const was = (node) => seen.get(node) ?? {};
  const nodes = new Array(plan.length).fill(null);
  const pair = (i, j) => {
    const entry = plan[i];
    const before = was(old[j]);
    if (entry.key !== undefined && before.key === entry.key) nodes[i] = old[j];
  };
  // An entry with no slot (the caret past the last line) has no counterpart,
  // so each run steps over one on its own side.
  let lo = 0;
  let oldLo = 0;
  for (let i = 0, j = 0; i < plan.length; ) {
    if (plan[i].slot === undefined) i++;
    else if (j < old.length && was(old[j]).slot === undefined) j++;
    else if (j < old.length && was(old[j]).slot === plan[i].slot) {
      pair(i++, j++);
      [lo, oldLo] = [i, j];
    } else break;
  }
  let newHi = plan.length;
  let oldHi = old.length;
  for (let i = newHi, j = oldHi; i > lo; ) {
    if (plan[i - 1].slot === undefined) i--;
    else if (j > oldLo && was(old[j - 1]).slot === undefined) j--;
    else if (j > oldLo && was(old[j - 1]).slot === plan[i - 1].slot) {
      pair(--i, --j);
      [newHi, oldHi] = [i, j];
    } else break;
  }
  if (newHi - lo === oldHi - oldLo) {
    for (let i = lo; i < newHi; i++) pair(i, oldLo + i - lo);
  }
  const next = new WeakMap();
  plan.forEach((entry, i) => {
    nodes[i] = entry.node ?? nodes[i] ?? entry.make();
    next.set(nodes[i], { slot: entry.slot, key: entry.key });
  });
  reconcile(parent, nodes);
  return next;
}

/**
 * Make `parent`'s children exactly `nodes`, in order, leaving any node that is
 * already in the right place untouched so the browser need not restyle it.
 */
function reconcile(parent, nodes) {
  const keep = new Set(nodes);
  let current = parent.firstChild;
  for (const node of nodes) {
    while (current !== null && current !== node && !keep.has(current)) {
      const after = current.nextSibling;
      current.remove();
      current = after;
    }
    if (current === node) current = current.nextSibling;
    else parent.insertBefore(node, current);
  }
  while (current !== null) {
    const after = current.nextSibling;
    current.remove();
    current = after;
  }
}
