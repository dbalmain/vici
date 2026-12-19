trait Show[A]:
  extension (a: A) def show: String
given Show[Int] with
  extension (a: Int) def show = a.toString
given intOrd: Ord[Int] = Ord.derived
class Box[+A](val a: A) derives Eq, Show
object O extends App with Logging:
  def run = ()
class D extends A
  with B
  with C
