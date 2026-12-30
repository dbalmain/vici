# Operators and numbers. A comment \
continues after a backslash, as jq reads it.
def f: .a |= . + 1;
def g($x; h): $x + h - 1 * 2 / 3 % 4;

.a = 1
| .b |= map(. * 2)
| .c += 1 | .d -= 1 | .e *= 2 | .f /= 2 | .g %= 2
| .h //= "default"
| del(.secret, .items[0])
| to_entries
| [
    .[]
    | select(.value == 1 or .value != 2 and (.value <= 3 or .value >= 4))
    | select(.value < 5 or .value > 6)
  ]
| [0, 12, 3.14, .5, 1e3, 2.5E-4, 1e+2, -7, -(1), -.x]
| (.[0] // .[1] // empty) # trailing comment
| f, g(1; .[0]), true, false, null, nan, infinite
