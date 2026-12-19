module Comments

(* a block comment *)
(* nested (* inner *) still *)
(* string "*)" inside *)
(* verbatim @"*)" inside *)
(* char '"' and '\"' and '\'' and '\n' *)
(* triple """ *) """ quoted *)
(**)
let mul = (*) 2 3
let x = 1 (* trailing *)
let f y =
    (* leading comment *) y + 1
let g y =
    y
  (* left comment *) |> id
(* empty (**) here *)
(* emoji '😀'"' ok *)
(* backslash in char '\\' done *)
