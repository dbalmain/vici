object Mods:
  open class A
  opaque type T = Int
  inline def f = 1
  transparent inline def g = 2
  infix def op(x: Int) = x
  erased val e: Int = 1
  tracked val t = 1
  into class I
  open val open = 1
  def open(p: Int) = p
  val x = a.infix
  inline
  def h = 3
  val y = inline 1 match
    case 1 => 2
  val z = inline
  val w = opaque max 42
  update def u = 1
  consume def c = 1
  inline if x then 1 else 2
  transparent trait Tr
  def m(erased x: Int) = x
  val v = update match
    case _ => 1
