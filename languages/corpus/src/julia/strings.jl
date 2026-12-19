plain = "a plain string"
escaped = "tab\tnewline\n quote \" backslash \\"
interp = "x is $x and the sum is $(x + y)"
nested = "outer $(string("inner ", length("deep")))"
triple = """
    A triple-quoted string may hold "quotes" and ""two"" of them.
    It also interpolates: $(join(["a", "b"], ", "))
    """
raw_string = raw"C:\path\to\file $not_interpolated"
pattern = r"^(\d+)-(\w+)$"i
bytes = b"\x01\x02"
version = v"1.10.2"
fmt = Printf.@sprintf("%5.2f", 3.14159)
cmd = `ls -la $dir`
triple_cmd = ```
    echo "hello"
    ```
char_a = 'a'
char_nl = '\n'
char_u = '\u00e9'
empty = ""
adjacent = "a"*"b"
md"""
# Heading
Some *markdown*.
"""
shell_cmd = raw`echo $HOME`
