object Cc:
  val a = bar(x:
    y, /* c */
    z)
  val b = baz(x:
    y, // c
    z)
  val c = qux(x:
    y, /* c */ /* d */
    z)
  val d = f(x:
    y, /* unterminated
    z)
  val e = g(x:
    y, /c
    z)
  val f = List(
    m:
      1,
    n)
