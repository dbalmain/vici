local function producer(lines)
  return coroutine.wrap(function()
    for _, line in ipairs(lines) do
      coroutine.yield(line:upper())
    end
  end)
end

local co = coroutine.create(function(a, b)
  local c = coroutine.yield(a + b)
  local d, e = coroutine.yield(c * 2)
  return d + e
end)

print(coroutine.resume(co, 1, 2))
print(coroutine.resume(co, 10))
print(coroutine.resume(co, 3, 4))
print(coroutine.status(co))

for line in producer({ "alpha", "beta" }) do
  print(line)
end
