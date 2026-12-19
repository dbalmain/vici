# 1 "generated.ml"
type t = { id : int; name : string } [@@deriving show, eq]

let[@inline] fast x = x + 1
let slow x = (x [@inlined never]) + 1

[@@@warning "-32"]

let unused = 0 [@@ocaml.deprecated "use something else"]

let ext = [%expr 1 + 2]
let%lwt result = Lwt.return 1
let poly : 'a. 'a -> 'a = fun x -> x

module M = struct
  type u = A | B [@@deriving ord]
end [@@warning "-37"]

external length : string -> int = "%string_length"
let open_local = M.(A)
let local () = let%lwt x = Lwt.return 1 in x
let matched x = match%lwt x with y -> y
