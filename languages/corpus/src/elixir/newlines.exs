# Operators that begin a continuation line.
total =
  1
  + 2
  - 3
  * 4
  / 5

joined = left
  <> right
  ++ more
  -- less
  |> process()
  && check
  || fallback
  == other
  != other
  =~ ~r/x/
  <= limit
  >= floor
  .. stop

word_ops = a
  and b
  or c
  in d
  not in e
  when f

arrows = a
  <- c
  <~ d
  <~> e
  <|> f
  <<< g
  <<~ h
  >>> i
  ~> j
  ~>> k
  ||| l
  &&& m
  ^^^ n
  ** o
  // p
  \\ q
  === r
  !== s
  => t
  :: u
  ...w
  +++ x
  --- y
  < z
  > zz
  | yy
  = xx

keyword_after = [
  in: 1,
  and: 2
]

arity = &Kernel.+/2
plus_slash = a
  + / 2

func(1, 2)
do_block = foo()
do
  :ok
end

clause = case a do
  x
  -> x
end

def guarded(x)
    when x > 0 do
  x
end

triple_colon = :::

chained = list
  .first()
