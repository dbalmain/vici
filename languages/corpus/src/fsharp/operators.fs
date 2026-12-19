module Operators

open System

[<Literal>]
let Answer = 42

type ExampleAttribute(value: string) =
    inherit Attribute()

module Constants =
    [<Literal>]
    let Config = "config"

[<Example(Constants.Config)>]
let tagged x = x

let piped x = x |> id |> string
let power x = x ** 2.0
let composed = id >> string << id
let big = 42I
let money = 1.0M
let wide = 1UL
let small = 5uy
let unsigned = 3u
let longer = 7L
let single = 1.5f
let hex = 0xFFu

let f (Some x) = x
let g (a, b) = a + b
let h ((x: int), y) = x * y

[<Example(Config)>]
let tagged = 1

let unwrap (Option.Some x) = x
let orZero None = 0
let typedSome (Some (x: System.String)) = x
