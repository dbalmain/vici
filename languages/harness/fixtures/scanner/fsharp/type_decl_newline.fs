namespace N

[<Measure>] type kg
[<Measure>] type m

type CsvFile
    private (path: string) =
    member _.Path = path

type Svc
    [<ImportingConstructor>]
    (dep: int) =
    member _.Dep = dep

type Ext
    with
        member _.X = 1

module M =
    [<Measure>] type s
    let x = 1
