module Kw

let f x =
    if x > 0 then
        1
    elif x < 0 then
        -1
    else
        0

let g x = if x then 1 else if x then 2 else 3

let h x =
    if x then 1
    else
        if x then 2
        else 3

let rec p x = q x
and q x = p x

let i =
    let y = 1 in y + 1

let j = let a = if true then 1 else 2 in a

do printfn "x"
for i in 1 .. 3 do
    printfn "%d" i

type T() =
    class
        member _.X = 1
    end

type S =
    struct
        val X: int
    end

let b = begin 1 end

type I =
    interface
        abstract M: unit -> unit
    end

type Impl() =
    interface System.IDisposable with
        member _.Dispose() = ()
    interface I
