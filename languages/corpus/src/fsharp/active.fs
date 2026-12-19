module Patterns

let (|Even|Odd|) n = if n % 2 = 0 then Even else Odd

let (|Int|_|) (text: string) =
    match System.Int32.TryParse text with
    | true, n -> Some n
    | _ -> None

let (|Prefix|_|) (prefix: string) (s: string) =
    if s.StartsWith prefix then Some(s.Substring prefix.Length) else None

let classify input =
    match input with
    | Int(Even as n) -> $"even {n}"
    | Int n -> $"odd {n}"
    | Prefix "cmd:" rest -> $"command {rest}"
    | "" | null -> "empty"
    | other -> other

let rec sum list =
    match list with
    | [] -> 0
    | [ x ] -> x
    | head :: tail -> head + sum tail

let first (a, _, _) = a
let point = {| X = 1; Y = 2 |}
