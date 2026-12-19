case value do
  {:ok, result} when result > 0 -> result
  {:error, _} = err -> err
  _ -> nil
end

cond do
  x > 10 -> :big
  true -> :small
end

if x do
  :yes
else
  :no
end

with {:ok, a} <- fetch(),
     {:ok, b} <- fetch_more(a) do
  a + b
else
  :error -> nil
end

for x <- 1..3, y <- [:a, :b], into: %{} do
  {x, y}
end

try do
  raise "boom"
rescue
  e in RuntimeError -> e
catch
  :exit, _ -> nil
after
  :done
end

receive do
  {:msg, m} -> m
after
  1000 -> :timeout
end

fun = fn
  0 -> :zero
  n when n > 0 -> :pos
end

result = fun.(1)
