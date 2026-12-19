class virtual shape name = object (self)
  val name : string = name
  method virtual area : float
  method describe = Printf.sprintf "%s: %.2f" name self#area
end

class circle r = object
  inherit shape "circle"
  val mutable radius = r
  method area = 3.14159 *. radius *. radius
  method grow k = radius <- radius *. k
  initializer print_endline "made a circle"
end

let c = new circle 2.0
let () = c#grow 1.5; print_endline c#describe

let point = object
  val x = 1
  method x = x
  method moved d = {< x = x + d >}
end

exception Not_positive of int
exception Empty

let check n = if n <= 0 then raise (Not_positive n) else n

let safe n =
  try check n with
  | Not_positive m -> -m
  | Empty | Exit -> 0
