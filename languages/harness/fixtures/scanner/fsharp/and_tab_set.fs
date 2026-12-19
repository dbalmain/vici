module AndTab

type T() =
    let mutable v = 0
    member _.X
        with get () = v
     and 	set (x: int) = v <- x
