module PpTrail

let f () =
    let a =
#if A
        1
#else // other branch
        2
#endif // done
    a

let g () =
    match x with
    | 1 ->
        let y = 2
        y
#endif // stray close
    | _ -> 3
