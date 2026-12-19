// Locals declared inside a parameter default are not parameters.
function f(x = (() => { const [local, ...rest] = xs; return local; })()) {}

function g([bound, ...rest] = xs) {
  return bound;
}

function h(x = (() => { const { local } = xs; return local; })()) {}
