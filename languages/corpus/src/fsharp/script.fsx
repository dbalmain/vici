#r "nuget: FSharp.Data, 6.4.0"
#load "Domain.fs"

open System.IO

(* Read a CSV, keep the rows over a threshold,
   and print a summary. *)
let threshold = 100.0

let rows =
    File.ReadAllLines "sales.csv"
    |> Array.skip 1
    |> Array.choose (fun line ->
        match line.Split ',' with
        | [| region; amount |] -> Some(region, float amount)
        | _ -> None)

for region, amount in rows do
    if amount > threshold then
        printfn $"{region}: {amount:F1}"

let mutable count = 0
while count < 3 do
    count <- count + 1
