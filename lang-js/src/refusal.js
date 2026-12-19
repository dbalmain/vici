// The one error every entry point throws when it declines its input: the
// formatter for a tree it cannot lay out, the highlighter for a package it
// cannot read. One class, so `instanceof Refusal` works whichever entry point
// it came from.

export class Refusal extends Error {}
