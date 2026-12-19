(* A plain comment. *)
(** A documentation comment for [f].
    @param x the input
    @return the input, unchanged *)
let f x = x

(* Nested (* comments *) close (* in (* order *) *) here. *)
let g = 2

(* A string in a comment can hold "*)" without closing it. *)
let h = 3

(* So can a character: '"' and '*' and ')' *)
let i = 4

(* A quoted string too: {|*)|} and {id| *) |id} *)
let j = 5

(* An apostrophe in a word doesn't start a character: don't, x' *)
let k' = 6

(* Extension nodes: {%foo.bar |*)|} *)
let l = 7

(**)
let m = 8
(***)
let n = 9
