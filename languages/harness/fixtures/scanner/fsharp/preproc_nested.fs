module PpNested

let f () =
    let a =
        1
#if A
#if B
        2
#endif
    a
#endif
    a

type T() =
    member _.X =
        1
#if C
    member _.Y = 2
#endif
    member _.Z = 3
