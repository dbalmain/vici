module Skip

let x =
#if A
    1
#else
    2
#endif

let l =
    [ 1
#if B // trailing
      2
#endif
      3 ]

let f a =
    a
#if C
// comment line
	// tabbed
let g = 1
#endif
