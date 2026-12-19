(* Values, functions and the standard operators. *)
let answer = 42
let pi = 3.14159
let big = 1_000_000L
let hex = 0xFF
let greeting = "hello, world"
let initial = 'h'
let flag = true && not false

let square x = x * x
let add ?(step = 1) ~base () = base + step
let rec fact n = if n <= 1 then 1 else n * fact (n - 1)

let compose f g x = f (g x)
let ( |>> ) x f = f x
let total = [ 1; 2; 3 ] |> List.map square |> List.fold_left ( + ) 0

let () =
  let open Printf in
  printf "%d %f %s\n" answer pi greeting;
  print_endline (string_of_int (add ~base:3 ()))
let default_step = 2
let add_default ?(step = default_step) () = step
