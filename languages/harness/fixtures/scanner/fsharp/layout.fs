module Layout

module Inner =
    let a = 1
        let b = 2
    let c = 3

let r =
    { A = 1;
      B = 2;
         C = 3 }

let ce =
    seq {
        yield 1
      yield 2
        yield 3 }

let pipe =
    xs
    |> List.map f
    || other
    && more
    + 1
    - 2
    :: tail
    := x
    .Method()

let tuple =
    (1
    , 2
    , 3)

let arms x =
    match x with
    |"A" -> 1
    |_ -> 2
    | Some y -> 3

let union =
    function
    |A -> 1
    |B -> 2

type U =
    | A
    | B of int

let x = [| 1; 2 |]
let y = {| A = 1 |}
let s = a; b
let semi =
    printfn "a";
    printfn "b"
let semi2 =
    f 1;
  + 2
let joined = query { for c in cs do join d in ds on (c = d) }
let anchored = Some <|
                 1
let st = 1
let w = 1
    // comment
let ww =   1
