object Str:
  val a = "plain \"escaped\" \n"
  val b = s"hi $name and ${expr + 1} \t"
  val c = raw"no \n escapes \" here $x"
  val d = """multi
  line "with" quotes """"
  val e = s"""interp $x
  ${y} more"""
  val f = raw"""raw $x \n
  done"""
  val g = f"$x%.2f"
  val h = ""
  val i = """"""
  val j = raw"\\"
  val k = foo"custom $x"
  val l = rawx"y"
  val m = ra
