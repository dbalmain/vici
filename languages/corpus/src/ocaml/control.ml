let classify n =
  match n with
  | 0 -> "zero"
  | n when n < 0 -> "negative"
  | 1 | 2 | 3 -> "small"
  | _ -> "large"

let rec sum_list = function [] -> 0 | x :: xs -> x + sum_list xs

let loops () =
  for i = 1 to 10 do
    print_int i
  done;
  for i = 10 downto 1 do
    ignore i
  done;
  let r = ref 0 in
  while !r < 5 do
    incr r
  done;
  !r

let ( let* ) = Option.bind
let ( and* ) a b = match a, b with Some x, Some y -> Some (x, y) | _ -> None

let pair =
  let* a = Some 1
  and* b = Some 2 in
  Some (a + b)

let lazy_value = lazy (print_endline "forced"; 42)
let arr = [| 1; 2; 3 |]
let () = arr.(0) <- arr.(1) + arr.(2)
let s = "abc"
let c = s.[1]
let fn = fun x y -> x - y
let labelled = List.map ~f:(fun x -> x) [] [@ocaml.warning "-6"]
