module Dedent

let outer () =
    let inner = 1
    inner
#if DEBUG
let afterIf = 2
#endif

type R =
    { X: int }
#if FOO
let z = 3
#else
let z = 4
#endif
