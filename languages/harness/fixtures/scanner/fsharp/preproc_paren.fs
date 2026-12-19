module Pp

let x = foo (a,
                b,
          #if A
                c
          #endif
                d)

let y =
    match v with
    | 1 -> 2
#if B
    /// doc
    | 3 -> 4
#endif
    | _ -> 5

let z =
    match v with
    | 1 -> 2
#if B
    / 2
#endif
    | _ -> 5

let w =
    [ 1
#ifdef X
      2 ]
