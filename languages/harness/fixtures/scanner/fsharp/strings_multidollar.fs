module Strs

let a = $$"""{"name": "{{name}}", "n": {{n + 1}}}"""
let b = $$$"""{{x}} {{{y}}} """""
let c = $"""triple {x} and {{literal}} """
let d = """plain "quoted" ""inner"" text"""
let e = $"{a} {b}"
let f = @"verbatim ""quoted"""
let g = """"""
let h = $$"""{{ }}"""
