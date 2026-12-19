module TypeApp

let a = List.empty<int>
let b = typeof<Map<string, int list>>
let c = f<int -> string>
let d x y = x<y
let e = 1.0<m s^-1>
let f = 23<kg^(-12345/123)>
let g = Dictionary<
            string,
            int>()
let h = Foo<string,
            int>.Bar
let i = (l<r)
let j = a<b-1>c
let k = box<|(inst :> IFoo).M
let l = 0.95m<``Risk %``>
