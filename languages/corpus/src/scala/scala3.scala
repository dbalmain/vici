package widgets3

import scala.util.Try

enum Color(val rgb: Int):
  case Red extends Color(0xff0000)
  case Green extends Color(0x00ff00)
  case Blue extends Color(0x0000ff)

enum Tree[+A]:
  case Leaf(value: A)
  case Node(left: Tree[A], right: Tree[A])

trait Show[A]:
  extension (a: A) def show: String

given Show[Int] with
  extension (a: Int) def show: String = a.toString

given intOrdering: Ordering[Int] = Ordering.Int

object Geometry:
  opaque type Meters = Double
  object Meters:
    def apply(d: Double): Meters = d
  extension (m: Meters)
    def +(other: Meters): Meters = m + other
    def value: Double = m

def describe(x: Int | String): String =
  x match
    case i: Int if i > 0 =>
      "positive"
    case i: Int =>
      "int"
    case s: String =>
      s"string $s"

def sumAll(xs: List[Int]): Int =
  var total = 0
  for x <- xs do
    total += x
  total

def check(n: Int): String =
  if n > 0 then
    "positive"
  else if n == 0 then
    "zero"
  else
    "negative"

def waitFor(n: Int): Unit =
  while n > 0 do
    println(n)
  end while

class Box[T](val item: T):
  def map[U](f: T => U): Box[U] =
    Box(f(item))
end Box

def using_[A](a: A)(using s: Show[A]): String = a.show

inline def twice(inline x: Int): Int = x * 2

@main def run(args: String*): Unit =
  val xs = List(1, 2, 3)
  val doubled = xs.map: x =>
    x * 2
  val result = Try:
    Integer.parseInt("42")
  println(doubled)
