local function range(n, m, step)
  step = step or 1
  return function(_, last)
    local nxt = last + step
    if nxt <= m then return nxt end
  end, nil, n - step
end

local function sorted_pairs(t)
  local keys = {}
  for k in pairs(t) do keys[#keys + 1] = k end
  table.sort(keys, function(a, b) return tostring(a) < tostring(b) end)
  local i = 0
  return function()
    i = i + 1
    local k = keys[i]
    if k ~= nil then return k, t[k] end
  end
end

for n in range(1, 10, 3) do io.write(n, " ") end
for k, v in sorted_pairs({ b = 2, a = 1, [3] = "three" }) do
  print(k, v)
end
print(next({}), rawget(_G, "print") == print, rawlen({ 1, 2 }))
