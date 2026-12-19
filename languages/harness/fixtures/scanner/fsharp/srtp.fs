module Srtp

let inline conv (x: ^a) : ^b = ((^a or ^b) : (static member op_Implicit: ^a -> ^b) x)
let inline conv2 x = (('T1 or 'T2) : (static member M: 'T1 -> 'T2) x)
let inline notgroup x = (^a)
let p = (orange, other)
