object Ll:
  val a = xs.map: x => x match
    case 1 => 2
    case _ => 3
  val b = xs.foreach: x => println(x)
  val c = xs.map: x => xs.map: y => y
  val d = 1
  val e = xs.map: x => x
    .toString
  val f = xs.map: x => if x then 1
    else 2
  val g = f(xs.map: x => x, 2)
  val h = xs.map: x => x }
