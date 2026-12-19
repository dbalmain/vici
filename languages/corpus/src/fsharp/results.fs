module Validation

type ValidationError =
    | Missing of field: string
    | TooLong of field: string * max: int

let required field (value: string option) =
    match value with
    | Some v when v.Trim() <> "" -> Ok v
    | _ -> Error(Missing field)

let maxLength field max (value: string) =
    if value.Length > max then Error(TooLong(field, max)) else Ok value

let validateName input =
    input
    |> required "name"
    |> Result.bind (maxLength "name" 40)
    |> Result.mapError (function
        | Missing f -> $"{f} is required"
        | TooLong(f, n) -> $"{f} must be at most {n} characters")

let parsed = System.Int32.TryParse "42"
let value = match parsed with | true, n -> Some n | false, _ -> None
