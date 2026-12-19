object Expressions {
  def classify(x: Any): String = x match {
    case 0 => "zero"
    case n: Int if n < 0 => "negative"
    case s: String => s"string of ${s.length}"
    case (a, b) => "pair"
    case head :: tail => "list"
    case Some(v) | Left(v) => "wrapped"
    case _ => "other"
  }

  def loops(): Unit = {
    for (i <- 1 to 10 if i % 2 == 0) println(i)
    val squares = for {
      i <- 1 until 5
      j = i * i
    } yield j
    var k = 0
    while (k < 3) {
      k += 1
    }
    do { k -= 1 } while (k > 0)
  }

  def errors(): Int =
    try {
      Integer.parseInt("x")
    } catch {
      case e: NumberFormatException => -1
    } finally {
      println("done")
    }

  val numbers = List(1, 0x1F, 1_000_000, 1L, 3.14, 1e10, 2.5f, 'c', '\n', true, false, null)
  val ops = (1 + 2) * 3 - 4 / 2 % 1
  val cmp = 1 < 2 && 3 >= 2 || !(4 == 5) && 6 != 7
  val bits = 1 << 2 | 3 & 4 ^ ~5
  val fn: Int => Int = x => x + 1
  val curried = (a: Int) => (b: Int) => a + b
  val placeholder = List(1, 2).map(_ * 2).filter(_ > 1)
  val tuple = (1, "two", 3.0)
  val symbolic = 1 :: 2 :: Nil
  val infix = List(1, 2) map { x => x * 2 }
  val ifExpr = if (cmp) "yes" else "no"
  lazy val block = {
    val a = 1
    a + 1
  }
  val multi = """line one
    |line two "quoted"
    |""".stripMargin
  val interp = s"value ${ops + 1} and $cmp"
  val raw = raw"a\nb"
  val escapes = "tab\tnewline\n quote\" unicodeé"
}
