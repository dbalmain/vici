module PpIfdefBody

let f () =
    let g =
        1
#ifdef A
    g
#endif
    g

let h () =
    match x with
    | 1 ->
        2
#ifdef B
    | 3 -> 4
#else
    | 5 -> 6
#endif
    | _ -> 7
