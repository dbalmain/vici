# Partial closing delimiters inside triple strings and commands.
a = """one "" two " three"""
b = ```one `` two ` three```
# Raw strings: an escaped delimiter, a doubled backslash, a lone backslash.
c = raw"a\"b\\c\d"
d = raw"""x\"""y"""
e = r`not \` a cmd`
# A string that ends on its first byte, and an escape at the start.
f = ""
g = "\$x"
h = """"""
# Deep and touching block comments.
#=#=#==#=#=#
#= a == b =# i = 1
#= # = #= =# =#
j = f(x)[1]{2}
