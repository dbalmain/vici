# Values, atoms and operators.
answer = 42
pi = 3.14159
big = 1_000_000
hex = 0xFF
char = ?a
flag = true and not false
nothing = nil
atom = :ok
quoted_atom = :"with spaces"
single_atom = :'single'
tuple = {:ok, "value"}
list = [1, 2, 3]
keyword = [name: "Ada", age: 36]
map = %{"key" => 1, other: 2}
range = 1..10
stepped = 1..10//2
concat = "a" <> "b"
joined = [1] ++ [2] -- [1]
piped = list |> Enum.map(&(&1 * 2)) |> Enum.sum()
negative = -1
positive = +1
spaced = answer - 1
unary = answer + -1
in_list = 1 in list
not_in_list = 4 not in list
not_in_spaced = 4 not   in list
cmp = answer >= 1 and answer <= 100 or answer != 7
strict = answer === 42 and answer !== 41
bits = Bitwise.band(1, 3) ||| 4

key_atom = :"user_#{id + 1}"
escaped_atom = :"a\nb"
opts = ["key": 1, "k_#{id}": 2, "a\nb": 3]
negated = not is_nil(x)
bang = !valid?(x)
neg = -abs(x)
captured = &foo(&1)
mask = ~~~flags
