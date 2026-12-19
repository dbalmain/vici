local function classify(n)
  if n < 0 then
    return "negative"
  elseif n == 0 then
    return "zero"
  else
    return "positive"
  end
end

for i = 10, 1, -3 do
  io.write(classify(i), " ")
end

local i = 0
while true do
  i = i + 1
  if i % 2 == 0 then goto continue end
  if i > 9 then break end
  print(i)
  ::continue::
end

repeat
  i = i - 1
until i <= 0 or not (i ~= 5)

do
  local scoped = "only here"
  print(scoped)
end
