/* A block comment, /* nested */ and closed. */

/**
 * A documentation block comment.
 */
int classify(int n) {
  if (n < 0) {
    return -1;
  } else if (n == 0) {
    return 0;
  }
  var steps = 0;
  while (n != 1) {
    n = n.isEven ? n ~/ 2 : 3 * n + 1;
    steps++;
  }
  do {
    steps--;
  } while (steps > 100);
  outer:
  for (var i = 0; i < 3; i++) {
    for (var j = 0; j < 3; j++) {
      if (i * j > 2) break outer;
      if (j == i) continue;
    }
  }
  return steps;
}

void main() {
  late final String label;
  label = classify(27) > 100 ? 'long' : 'short';
  int? maybe;
  maybe ??= 7;
  print('$label ${maybe!} ${0xFF} ${1e3} ${.5} ${true && !false}');
}
