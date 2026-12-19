object B:
  def f =
    /* leading */ body
  def g =
  /* at width */ val x = 1
  /* nested /* deeper */ still */
  val a = 1 /* trailing */
  val b = 2
  /* multi
     line */
  val c = 3
  def h =
    1
  /* after outdent */ /* two */ val d = 4
  def i =
    1
  /* c */ // line
  val e = 5
  val s = "/* not a comment */"
  def j =
    /* only comment */
    2
  def k =
    1
// line at outdent
  val q = 1
