module TryWith

let f () =
    try
        failwith "x"
    with
    | e -> ()

let g () =
    try
    failwith "x"
    with _ -> ()

let h () =
    try
        1
    finally
        ()

let m x =
    match x with
    | Some v -> v
    | None -> 0

type R = { A: int } with
    member r.B = r.A
