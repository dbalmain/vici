local function counter(start, step)
  local n = start or 0
  step = step or 1
  return function()
    n = n + step
    return n
  end
end

local next_id = counter(100)
print(next_id(), next_id())

local function memoize(fn)
  local cache = {}
  return function(arg)
    local hit = cache[arg]
    if hit == nil then
      hit = fn(arg)
      cache[arg] = hit
    end
    return hit
  end
end

local fib
fib = memoize(function(n)
  if n < 2 then return n end
  return fib(n - 1) + fib(n - 2)
end)

print(fib(80))
