package com.example.idioms

import scala.annotation.tailrec

trait Consumer[-A]:
  def accept(a: A): Unit
  val label: String
  var count: Int

class Account(val id: Long):
  self: Auditable =>
  def this() = this(0L)

trait Auditable

enum Level derives CanEqual:
  case Low, High

@scala.deprecated("use other", "1.0")
@throws[java.io.IOException]
def risky(): Unit = ()

@tailrec
def sum(xs: List[Int], acc: Int = 0): Int = xs match
  case Nil => acc
  case h :: t => sum(t, acc + h)

def identity[A](a: A): A = a
val n = identity[Int](3)
val mapped = List(1, 2) map: x =>
  x + 1
val pair = 1 -> "one"
def withCtx(using ctx: String): String = ctx
val ctxFn: String ?=> String = withCtx
val report = s"""total ${n}
  done"""
val page = <div><br/><!-- note --><![CDATA[raw <text>]]></div>
val proc = <?xml-stylesheet href="a.css"?>
