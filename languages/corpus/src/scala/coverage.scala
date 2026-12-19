//> using scala 3.5
//> using dep "org.typelevel::cats-core:2.12.0"

// A tour of the forms the other corpus files leave out.
package demo

import scala.collection.mutable.{Map => MMap, Set as MSet}
import cats.syntax.all.*
export Registry.{lookup, register}

/* A block comment /* nested */ before a definition. */
open class Base(protected val name: String):
  def describe: String = s"Base($name)"
  override def toString: String = this.describe

transparent trait Marker
infix def combine(a: Int, b: Int): Int = a + b
opaque type UserId = Long

class Child(name: String, val age: Int) extends Base(name), Marker:
  // super calls and this-references
  override def describe: String = super.describe + s" age ${age + 0}"
  def self: Child = this
  private[demo] var counter = 0

object Registry:
  private val entries = MMap.empty[String, Int]
  def lookup(key: String): Option[Int] = entries.get(key)
  def register(key: String, value: Int): Unit =
    entries(key) = value
  end register

  inline def twice(inline x: Int): Int = x * 2
  val raw = raw"C:\path\$name"
  val multi = """line one
    |line "two"
    |""".stripMargin
  val fmt = f"${3.14159}%.2f and $raw"
  val char = 'x'
  val escaped = '\n'
  val unicode = "caf\u00e9 ✓"
  val sym = Symbol("s")
  val markup = <p class="note">{multi}</p>

def classify(x: Any): String = x match
  case 0 | 1 => "small"
  case s: String if s.nonEmpty => s
  case (a, b) => s"pair $a $b"
  case Some(v) => v.toString
  case _ => "other"

def loop(n: Int): Int =
  var i = 0
  while i < n do
    i += 1
  for
    x <- 1 to n
    if x % 2 == 0
    y = x * x
  yield y
  try
    throw new IllegalStateException("boom")
  catch
    case e: IllegalStateException => return -1
  finally
    println("done")
  i

val inc: Int => Int = _ + 1
val poly = [T] => (t: T) => List(t)
type Pair = [A] =>> (A, A)
val doubled = List(1, 2, 3).map: x =>
  x * 2
val nothing = null
val yes = true && !false

@main def run(args: String*): Unit =
  given Ordering[Int] = Ordering.Int
  def sorted(xs: List[Int])(using ord: Ordering[Int]) = xs.sorted
  println(sorted(List(3, 1, 2)))
