# Local bindings in patterns, including a named splat in a find pattern.

case xs
in [a, b]
  a
end

ys in [*head, 1, *tail]
