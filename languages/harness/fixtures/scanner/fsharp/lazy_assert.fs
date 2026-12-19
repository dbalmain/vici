module Lazy

let a =
    lazy
        printfn "x"
        1

let b () =
    assert
        (1 = 1)
    ()

let c = (lazy
           42)

let d = { new obj() with
            member _.ToString() =
                lazy
                  "s" |> string }
