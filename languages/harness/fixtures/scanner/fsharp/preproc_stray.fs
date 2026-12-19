module Stray

let chain xs =
    xs
    |> List.map id
#if NET
    .ToString()
#else
    |> string
#endif

let r =
    { A = 1
#if X
      B = 2
#endif
    }

let t = (1,
#if Y
         2)
#else
         3)
#endif
