# A line comment.
/* A block comment. */
let
  inherit (builtins) map filter length;
  x = 1;
  y = 2.5;
  neg = -x;
  sum = x + 2 * 3 - 4 / 2;
  same = x == 1 && y != 3 || !false;
  cmp = x < 2 && x <= 2 && x > 0 && x >= 0;
  impl = true -> false;
  list = [ 1 "two" ./three.nix null ];
  joined = [ 1 ] ++ [ 2 ];
  merged = { a = 1; } // { b = 2; };
  has = merged ? a;
  sel = merged.a or 0;
  nested = { a.b.c = 1; "quoted key" = 2; ${"dyn"} = 3; };
  rec_set = rec { a = 1; b = a + 1; };
  f = x: x * 2;
  g = { a, b ? 2, ... }: a + b;
  h = args@{ a, ... }: a;
  curried = a: b: a + b;
  piped = f (curried 1 2);
  cond = if x > 0 then "pos" else "nonpos";
  checked = assert x > 0; x;
  scoped = with merged; a + b;
  uri = https://example.com/path;
  home = ~/config;
  search = <nixpkgs>;
  abs = /etc/hosts;
  rel = ./src/${"main"}.c;
in
  map f (filter (n: n > 1) [ 1 2 3 ])
