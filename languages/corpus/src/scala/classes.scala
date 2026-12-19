package com.example.widgets

import scala.collection.mutable
import scala.concurrent.{Future, ExecutionContext}
import java.time._

/** A widget, documented with Scaladoc.
  *
  * @param id the identifier
  */
final case class Widget(id: Long, name: String, tags: List[String] = Nil)

sealed trait Shape {
  def area: Double
}

object Shape {
  case class Circle(r: Double) extends Shape {
    def area: Double = math.Pi * r * r
  }
  case class Rect(w: Double, h: Double) extends Shape with Serializable {
    override def area: Double = w * h
  }
}

abstract class Repo[A <: AnyRef, +B](val name: String)(implicit ec: ExecutionContext) {
  protected var count: Int = 0
  private[widgets] lazy val cache = mutable.Map.empty[Long, A]

  def find(id: Long): Option[A]

  def all: Seq[A] = cache.values.toSeq

  @deprecated("use find", "1.0")
  def get(id: Long): A = find(id).getOrElse(throw new NoSuchElementException(s"no $id"))
}

class Counter {
  private var n = 0
  def inc(): Unit = { n += 1 }
  def value = n
}

object Main extends App {
  val w = Widget(1L, "first", List("a", "b"))
  val copy = w.copy(name = "second")
  val shapes: List[Shape] = List(Shape.Circle(1.0), Shape.Rect(2, 3))
  val total = shapes.map(_.area).sum
  println(f"total: $total%.2f")
  val Widget(id, name, _) = w
  type Id = Long
  implicit val ordering: Ordering[Widget] = Ordering.by(_.id)
}
