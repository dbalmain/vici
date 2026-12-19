module People

[<CLIMutable>]
type Person =
    { First: string
      Last: string
      Age: int }

    member p.FullName = $"{p.First} {p.Last}"

[<RequireQualifiedAccess>]
type Role =
    | Admin
    | Editor of sections: string list
    | Viewer

let ada = { First = "Ada"; Last = "Lovelace"; Age = 36 }
let older = { ada with Age = ada.Age + 1 }

let canEdit section role =
    match role with
    | Role.Admin -> true
    | Role.Editor sections -> List.contains section sections
    | Role.Viewer -> false

let byAge people = people |> List.sortBy (fun p -> p.Age) |> List.map _.FullName
