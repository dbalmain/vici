object M:
  def f(x: Int) = x match
  case 1 => "one"
  case 2 =>
    "two"
  case _ => "many"

  def g(x: Int) =
    x match
      case 1 =>
        a
        || b
      case _ =>
        c
    end match

  def h = try risky() catch
    case e: Exception => 0
  finally cleanup()

  def k(v: Int) = {
    v match
    case 0 => 1
    case n => n
  }
  val p = v match
    case 0 => 1
    // between cases
    case 1 => 2
    /* block between */
    case _ => 3
  enum Color:
    case Red, Green
    case Blue
  case class Point(x: Int)
  case object Origin
