type 'a box = { contents : 'a }

let map_box f { contents } = { contents = f contents }

let colors = [ `Red; `Green; `Rgb (1, 2, 3) ]

let name = function
  | `Red -> "red"
  | `Green -> "green"
  | `Rgb (r, g, b) -> string_of_int (r + g + b)
  | #other -> "other"
and other_names = [ "x" ]

type other = [ `Blue | `Black ]

let open_variant (x : [> `A | `B ]) = x
let closed_variant (x : [< `A | `B ]) = match x with `A -> 1 | `B -> 2

type 'a constrained = 'a constraint 'a = [< `X | `Y ]

let id : 'a -> 'a = fun x -> x
let pair : 'a * 'b -> 'b * 'a = fun (a, b) -> (b, a)
let coerce x = (x :> [ `A | `B ])
