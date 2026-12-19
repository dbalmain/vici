object L:
  val a = xs.map: x =>
    x + 1
  val b = xs.foldLeft(0): (acc, x) =>
    acc + x
  val c = xs.map: x => x * 2
  val d = xs.collect: case x if x > 0 => x
  val e = xs.map: [T] => (t: T) =>
    t
  val f = xs.map: x ⇒
    x
  val g = xs.filter: x ?=> x
  val h = xs.map: _ =>
    1
  val i = f(xs.map: x => x)
  val j = xs.map:
    x => x
  val k = xs.map: x => // trailing comment
    x
  val m = xs.map: x =>

  val n = 1
