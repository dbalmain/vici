module Quot

let q = <@ 1 + 1 @>
let u = <@@ 1 + 1 @@>
let r = <@ fun x -> x @>
let s = a @ b
let t = a @@ b
let v =
    <@
        let x = 1
        x
    @>
