object T:
  def f(c: Boolean) =
    if c then 1
    else 2
  def g =
    try a
    catch case _ => b
    finally c
  def h =
    if (c) foo else bar
  def i =
    for x <- xs
    yield x
  def j =
    while c do
      step()
  def k =
    if c then
      1
    else if d then
      2
    else
      3
  def l = if (a) b
  else c
  def m =
    try
      a
    catch
      case _ => b
