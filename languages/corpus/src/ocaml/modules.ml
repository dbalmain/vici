module type ORDERED = sig
  type t
  val compare : t -> t -> int
end

module Make_set (Ord : ORDERED) : sig
  type elt = Ord.t
  type t
  val empty : t
  val add : elt -> t -> t
  val mem : elt -> t -> bool
end = struct
  type elt = Ord.t
  type t = elt list

  let empty = []
  let rec add x = function
    | [] -> [ x ]
    | y :: rest as s ->
        let c = Ord.compare x y in
        if c = 0 then s else if c < 0 then x :: s else y :: add x rest
  let mem x s = List.exists (fun y -> Ord.compare x y = 0) s
end

module Int_set = Make_set (Int)
module S = Stdlib.String

include struct
  let hidden = 1
end

let first_class = (module Int : ORDERED with type t = int)
let s = Int_set.(empty |> add 3 |> add 1)
let () = assert (Int_set.mem 3 s)
