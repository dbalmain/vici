module Errors

exception ParseError of line: int * message: string

let parseLine n (line: string) =
    if line.StartsWith "#" then None
    elif line.Contains "=" then
        let parts = line.Split('=', 2)
        Some(parts.[0].Trim(), parts.[1].Trim())
    else
        raise (ParseError(n, "expected key = value"))

let load (path: string) =
    try
        try
            use reader = new System.IO.StreamReader(path)
            reader.ReadToEnd().Split '\n'
            |> Array.mapi parseLine
            |> Array.choose id
            |> Map.ofArray
        with
        | ParseError(n, msg) ->
            eprintfn "line %d: %s" n msg
            Map.empty
        | :? System.IO.FileNotFoundException as ex ->
            failwithf "missing config: %s" ex.FileName
    finally
        printfn "done"
