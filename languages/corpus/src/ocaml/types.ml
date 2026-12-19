type color = Red | Green | Blue | Rgb of int * int * int

type 'a tree =
  | Leaf
  | Node of 'a tree * 'a * 'a tree

type point = { x : float; y : float; mutable label : string }

type shape = [ `Circle of float | `Square of float ]

type _ expr =
  | Int : int -> int expr
  | Bool : bool -> bool expr
  | If : bool expr * 'a expr * 'a expr -> 'a expr

let origin = { x = 0.0; y = 0.0; label = "origin" }
let moved = { origin with x = 1.5 }

let rec depth = function
  | Leaf -> 0
  | Node (l, _, r) -> 1 + max (depth l) (depth r)

let area : shape -> float = function
  | `Circle r -> 3.14 *. r *. r
  | `Square s -> s *. s

let rec eval : type a. a expr -> a = function
  | Int n -> n
  | Bool b -> b
  | If (c, t, e) -> if eval c then eval t else eval e

let to_hex = function
  | Red -> "#f00"
  | Green -> "#0f0"
  | Blue -> "#00f"
  | Rgb (r, g, b) -> Printf.sprintf "#%02x%02x%02x" r g b
