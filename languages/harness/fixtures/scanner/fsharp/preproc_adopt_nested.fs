module M

module N =
    let y = 1
    #ifA
    let w = 2
    #if B
    let z = 3
    #endif
    #endif
