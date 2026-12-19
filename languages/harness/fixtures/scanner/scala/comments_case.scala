object Cm:
  def f(x: Int) = x match
    case 1 =>
      a
    // between cases
    case 2 =>
      b
  // after the match
  def g(x: Int) = x match
    case 1 =>
      a
  /* block */
    case 2 =>
      b
  def h(x: Int) = x match
    case 1 =>
      a
// at column zero
    case 2 => b
  def i =
    1
    /* same */ + 2
  def j =
    1
  /* doc */ override def toString = ""
  def k =
    if c then
      1
      // trailing
  val l = 2
  def m =
    a
  /*
   */
  val n = 3
  def o =
    p match
      case 1 =>
        q
      // gap

      case 2 =>
        r
