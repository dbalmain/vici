module Text

let name = "world"
let greeting = $"Hello, {name}!"
let padded = $"{42,8:N2}|{name,-10}|"
let escaped = "tab\tquote\"backslash\\ unicode \u00e9"
let verbatim = @"C:\temp\new ""quoted"""
let triple = """He said "hi" and left."""
let tripleInterp = $"""{name} said "{greeting}" """
let bytes = "ascii"B
let multi = """
    line one
    line two
"""
let formatted = sprintf "%s has %d items costing %.2f" name 3 9.99
printfn "%s %s %s %s" greeting padded escaped verbatim
