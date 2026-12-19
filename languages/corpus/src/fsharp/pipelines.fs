module Pipelines

let words (text: string) =
    text.Split([| ' '; '\n'; '\t' |], System.StringSplitOptions.RemoveEmptyEntries)
    |> Array.map (fun w -> w.ToLowerInvariant())
    |> Array.countBy id
    |> Array.sortByDescending snd
    |> Array.truncate 10

// Point-free: add one, then keep the evens.
let compose = List.map ((+) 1) >> List.filter (fun n -> n % 2 = 0)

let squares = [ for n in 1..10 do if n % 3 <> 0 then yield n * n ]
let evens = [| 0..2..20 |]
let lazyNumbers = seq { for i in 1 .. 1000 -> i * i } |> Seq.take 5

printfn "%A %A %A %A" (compose [ 1; 2; 3 ]) squares evens (List.ofSeq lazyNumbers)
