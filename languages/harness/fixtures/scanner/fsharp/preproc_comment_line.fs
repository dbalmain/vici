module PpComment

let l =
    [ 1
#if B
      // c
      2
#endif
      // after endif
      3 ]

let m =
    [ 1
#if C
      2
#else
      // else comment
      3
#endif
      ]
