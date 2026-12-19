module AndNl

let rec f x = g x
and
    g x = f x

type A() =
    member _.X = 1
and
    B() =
    member _.Y = 2
