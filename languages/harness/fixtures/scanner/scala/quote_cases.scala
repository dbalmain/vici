object Rq:
  def f(x: Any) = x match {
    case "a => b" => 0
    case '(' => 1
    case ')' => 2
    case '{' => 3
    case '}' => 4
    case '[' => 5
    case ']' => 6
    case `then` => 7
    case '\'' => 8
    case '\\' => 9
    case 'a' => 10
    case "x\"y" if s == ")" => 11
    case s"pre$rest" => 12
    case 'sym => 13
    case ` => ` => 14
    case (a, b) /* => */ => 15
    case d ⇒ => 16
    case e <- f => 17
    case '\n' => 18
    case 'ab' => 19
  }
  def g0(x: Any) = x match
    case "a => b" => 0
  def g1(x: Any) = x match
    case '(' => 1
  def g2(x: Any) = x match
    case ')' => 2
  def g3(x: Any) = x match
    case '{' => 3
  def g4(x: Any) = x match
    case '}' => 4
  def g5(x: Any) = x match
    case '[' => 5
  def g6(x: Any) = x match
    case ']' => 6
  def g7(x: Any) = x match
    case `then` => 7
  def g8(x: Any) = x match
    case '\'' => 8
  def g9(x: Any) = x match
    case '\\' => 9
  def g10(x: Any) = x match
    case 'a' => 10
  def g11(x: Any) = x match
    case "x\"y" if s == ")" => 11
  def g12(x: Any) = x match
    case s"pre$rest" => 12
  def g13(x: Any) = x match
    case 'sym => 13
  def g14(x: Any) = x match
    case ` => ` => 14
  def g15(x: Any) = x match
    case (a, b) /* => */ => 15
  def g16(x: Any) = x match
    case d ⇒ => 16
  def g17(x: Any) = x match
    case e <- f => 17
  def g18(x: Any) = x match
    case '\n' => 18
  def g19(x: Any) = x match
    case 'ab' => 19
  val z = y match { case '
  }
