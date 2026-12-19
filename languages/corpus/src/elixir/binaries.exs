bin = <<1, 2, 3>>
sized = <<x::size(8), rest::binary>>
utf = <<"héllo"::utf8>>
<<head, tail::binary>> = bin
pinned = ^head
captured = &(&1 + &2)
captured_fun = &String.upcase/1
struct = %Geometry.Shape{name: "sq", sides: 4}
updated = %{struct | sides: 5}
access = map[:key]
dot = map.key
call = Mod.fun(arg)
remote = :erlang.term_to_binary(bin)
anon = fn x, y -> x + y end
default = fn x \\ 1 -> x end

empty = <<>>
<<len::unsigned-big-size(16), rest::binary>> = packet
