module Fetch

open System.Net.Http
open System.Threading.Tasks

let client = new HttpClient()

let fetchLength (url: string) =
    task {
        let! response = client.GetAsync url
        response.EnsureSuccessStatusCode() |> ignore
        let! body = response.Content.ReadAsStringAsync()
        return url, body.Length
    }

let fetchAll urls : Task<(string * int)[]> =
    urls |> Seq.map fetchLength |> Task.WhenAll

let retry times (work: unit -> Async<'T>) =
    let rec loop n =
        async {
            try
                return! work ()
            with ex when n > 0 ->
                do! Async.Sleep 200
                return! loop (n - 1)
        }
    loop times
