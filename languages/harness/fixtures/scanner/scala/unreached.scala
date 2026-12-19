object U:
  val a = if c then 1
      else 2
  val b = for x <- xs
      yield x
  val c = while p
      do q
  val d = try r
      catch h
  val e = try r
      finally s
  val t =
    a
      | b
  val v =
    a
      & b
  f(g {
    x
  } )
  h(i {
    y
  }) ]
  foo_+= 1
  bar_! x
  val w = a
    + -b
  val y = a
    - !c
  val z = a
    * ~d
  def m =
    try
      a
    catch
      case _ => b
  def n =
    try a
    catch case _ => b
  def o(x: Any) = x match {
    case '() => 1
    case ')( => 2
    case '{} => 3
    case '}{ => 4
    case '[] => 5
    case '][ => 6
    case k if a / b > 1 => 7
  }
