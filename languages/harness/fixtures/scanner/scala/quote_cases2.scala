object Rq2:
  def g0(x: Any) = x match
    case "a => b" => 0
    case _ => 0
  val after0 = 1
  def g1(x: Any) = x match
    case '(' => 1
    case _ => 0
  val after1 = 1
  def g2(x: Any) = x match
    case ')' => 2
    case _ => 0
  val after2 = 1
  def g3(x: Any) = x match
    case '{' => 3
    case _ => 0
  val after3 = 1
  def g4(x: Any) = x match
    case '}' => 4
    case _ => 0
  val after4 = 1
  def g5(x: Any) = x match
    case '[' => 5
    case _ => 0
  val after5 = 1
  def g6(x: Any) = x match
    case ']' => 6
    case _ => 0
  val after6 = 1
  def g7(x: Any) = x match
    case `then` => 7
    case _ => 0
  val after7 = 1
  def g8(x: Any) = x match
    case '\'' => 8
    case _ => 0
  val after8 = 1
  def g9(x: Any) = x match
    case '\\' => 9
    case _ => 0
  val after9 = 1
  def g10(x: Any) = x match
    case 'a' => 10
    case _ => 0
  val after10 = 1
  def g11(x: Any) = x match
    case "x\"y" if s == ")" => 11
    case _ => 0
  val after11 = 1
  def g12(x: Any) = x match
    case s"pre$rest" => 12
    case _ => 0
  val after12 = 1
  def g13(x: Any) = x match
    case 'sym => 13
    case _ => 0
  val after13 = 1
  def g14(x: Any) = x match
    case ` => ` => 14
    case _ => 0
  val after14 = 1
  def g15(x: Any) = x match
    case (a, b) /* => */ => 15
    case _ => 0
  val after15 = 1
  def g16(x: Any) = x match
    case d ⇒ => 16
    case _ => 0
  val after16 = 1
  def g17(x: Any) = x match
    case e <- f => 17
    case _ => 0
  val after17 = 1
  def g18(x: Any) = x match
    case '\n' => 18
    case _ => 0
  val after18 = 1
  def g19(x: Any) = x match
    case 'ab' => 19
    case _ => 0
  val after19 = 1
  def g20(x: Any) = x match
    case '()  => 20
    case _ => 0
  val after20 = 1
  def g21(x: Any) = x match
    case ')(  => 21
    case _ => 0
  val after21 = 1
  def g22(x: Any) = x match
    case '{}  => 22
    case _ => 0
  val after22 = 1
  def g23(x: Any) = x match
    case '}{  => 23
    case _ => 0
  val after23 = 1
  def g24(x: Any) = x match
    case '[]  => 24
    case _ => 0
  val after24 = 1
  def g25(x: Any) = x match
    case '][  => 25
    case _ => 0
  val after25 = 1
  def g26(x: Any) = x match
    case k if a / b > 1 => 26
    case _ => 0
  val after26 = 1
  def g27(x: Any) = x match
    case "=>" => 27
    case _ => 0
  val after27 = 1
  def g28(x: Any) = x match
    case `=>` => 28
    case _ => 0
  val after28 = 1
  def g29(x: Any) = x match
    case '='  => 29
    case _ => 0
  val after29 = 1
  def g30(x: Any) = x match
    case '>'  => 30
    case _ => 0
  val after30 = 1
  def g31(x: Any) = x match
    case '\''  => 31
    case _ => 0
  val after31 = 1
  def h0(x: Any) = x match {
    case "a => b" => 0
    case _ => 0
  }
  def h1(x: Any) = x match {
    case '(' => 1
    case _ => 0
  }
  def h2(x: Any) = x match {
    case ')' => 2
    case _ => 0
  }
  def h3(x: Any) = x match {
    case '{' => 3
    case _ => 0
  }
  def h4(x: Any) = x match {
    case '}' => 4
    case _ => 0
  }
  def h5(x: Any) = x match {
    case '[' => 5
    case _ => 0
  }
  def h6(x: Any) = x match {
    case ']' => 6
    case _ => 0
  }
  def h7(x: Any) = x match {
    case `then` => 7
    case _ => 0
  }
  def h8(x: Any) = x match {
    case '\'' => 8
    case _ => 0
  }
  def h9(x: Any) = x match {
    case '\\' => 9
    case _ => 0
  }
  def h10(x: Any) = x match {
    case 'a' => 10
    case _ => 0
  }
  def h11(x: Any) = x match {
    case "x\"y" if s == ")" => 11
    case _ => 0
  }
  def h12(x: Any) = x match {
    case s"pre$rest" => 12
    case _ => 0
  }
  def h13(x: Any) = x match {
    case 'sym => 13
    case _ => 0
  }
  def h14(x: Any) = x match {
    case ` => ` => 14
    case _ => 0
  }
  def h15(x: Any) = x match {
    case (a, b) /* => */ => 15
    case _ => 0
  }
  def h16(x: Any) = x match {
    case d ⇒ => 16
    case _ => 0
  }
  def h17(x: Any) = x match {
    case e <- f => 17
    case _ => 0
  }
  def h18(x: Any) = x match {
    case '\n' => 18
    case _ => 0
  }
  def h19(x: Any) = x match {
    case 'ab' => 19
    case _ => 0
  }
  def h20(x: Any) = x match {
    case '()  => 20
    case _ => 0
  }
  def h21(x: Any) = x match {
    case ')(  => 21
    case _ => 0
  }
  def h22(x: Any) = x match {
    case '{}  => 22
    case _ => 0
  }
  def h23(x: Any) = x match {
    case '}{  => 23
    case _ => 0
  }
  def h24(x: Any) = x match {
    case '[]  => 24
    case _ => 0
  }
  def h25(x: Any) = x match {
    case '][  => 25
    case _ => 0
  }
  def h26(x: Any) = x match {
    case k if a / b > 1 => 26
    case _ => 0
  }
  def h27(x: Any) = x match {
    case "=>" => 27
    case _ => 0
  }
  def h28(x: Any) = x match {
    case `=>` => 28
    case _ => 0
  }
  def h29(x: Any) = x match {
    case '='  => 29
    case _ => 0
  }
  def h30(x: Any) = x match {
    case '>'  => 30
    case _ => 0
  }
  def h31(x: Any) = x match {
    case '\''  => 31
    case _ => 0
  }
