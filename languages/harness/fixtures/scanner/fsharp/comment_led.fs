module CommentLed

type C() =
    member _.A =
        let v = 1
        v
(* c *) member _.B = 2
    (* c *) member _.C = 3

let h x =
    let y =
        x
    (* note *) y

let k x =
    x
(* only comment *)
    + 1

let lz =
    lazy
        (* body *) 42

let m x =
    match x with
    | 1 -> 2
  (* c *) | _ -> 3
