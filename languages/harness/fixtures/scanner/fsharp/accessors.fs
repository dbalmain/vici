module Acc

type T() =
    let mutable v = 0
    member this.P
        with get () = v
        and set (x) = v <- x
    member this.Q
        with get () = v
        and [<Obsolete>] set (x) = v <- x

and U() =
    member _.Z = 1

type V() =
    member this.R
        with get () = 1
and W() =
    member _.Y = 2
