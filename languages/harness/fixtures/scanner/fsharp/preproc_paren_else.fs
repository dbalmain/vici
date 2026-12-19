module M

let f () =
    (
#if A
        1
#else
        2
#endif
    )
