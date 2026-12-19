let
  name = "world";
  plain = "hello";
  interp = "hello, ${name}!";
  escapes = "tab\t newline\n quote\" dollar\${name} backslash\\";
  dollars = "$$ and $name and $${not} and $$${name}";
  indented = ''
    first line
    interp ${name}
    escaped ''${name} and '''quote and ''\n
    dollar $$ here
  '';
  empty = "";
  emptyIndented = '''';
in
  plain + interp
