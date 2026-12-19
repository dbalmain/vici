module Collections

type Stack<'T> =
    private { Items: 'T list }

    static member Empty: Stack<'T> = { Items = [] }
    member this.Push(item: 'T) = { Items = item :: this.Items }

    member this.TryPop() =
        match this.Items with
        | [] -> None
        | top :: rest -> Some(top, { Items = rest })

let inline add< ^T when ^T: (static member (+): ^T * ^T -> ^T)> (a: ^T) (b: ^T) = a + b

let pairUp<'a, 'b> (xs: 'a list) (ys: 'b list) : ('a * 'b) list = List.zip xs ys

let lookup (key: 'k) (map: Map<'k, 'v>) : 'v option when 'k: comparison = Map.tryFind key map

let cache = System.Collections.Generic.Dictionary<string, int>()
cache["a"] <- 1
