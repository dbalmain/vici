module M

module N =
    let y = 1
    #ifA
    let z =
        id
    x
    #endif
