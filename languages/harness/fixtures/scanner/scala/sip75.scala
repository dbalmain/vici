object Sip:
  val f = case (a, b) => a
  val g = xs.map(case (a, b) => b)
  for case x <- xs do println(x)
  val h = try a catch case _ => b
  val i = xs.collect:
    case 1 => 2
