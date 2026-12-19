module Preproc

#if DEBUG
let mode = "debug"
#else
let mode = "release"
#endif

let f x =
    let y = x + 1
#if TRACE
    printfn "%d" y
#endif
    y

let g x =
    match x with
    | 1 -> "one"
#if EXTRA
    | 2 -> "two"
#endif
    | _ -> "many"

#if A
#if B
let nested = 1
#endif
#endif
