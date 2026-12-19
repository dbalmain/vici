object Rl:
  def f(x: Any) = x match
    case "a => b" => 1
    case '(' => 2
    case ')' => 3
    case '{' => 4
    case '}' => 5
    case '[' => 6
    case ']' => 7
    case `then` => 8
    case '\'' => 9
    case '\\' => 10
    case 'a' => 11
    case "x\"y" if s == ")" => 12
    case s"pre$rest" => 13
    case 'sym => 14
    case ` => ` => 15
    case "unterminated => 16
    case '
    case (a, b) /* => */ => 17
    case c // => comment
      => 18
    case d ⇒ 19
    case e <- f => 20
  val g = h(x:
    y, ")" + '(' + "(")
  val i = for case (a, b) <- xs if "a" == "b" yield a
  val j = xs.map(case (a, b) => b + ")")
  def k =
    if a then "(" else ')'
  def l =
    if (a == '(') b
    else c
