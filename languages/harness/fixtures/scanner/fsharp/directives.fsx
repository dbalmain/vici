#r "nuget: Foo"
#load "other.fsx"
#nowarn "40"
#indent "off"
#light
# 12 "file.fs"
#line 5 "x.fs"
let a = 1
#if INTERACTIVE
let b = 2
#endif
let c = 3;;
printfn "%d" c;;
exit 0;
