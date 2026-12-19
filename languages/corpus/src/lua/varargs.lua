local function sum(...)
  local total = 0
  for _, v in ipairs({ ... }) do
    total = total + v
  end
  return total, select("#", ...)
end

local function pack_all(...)
  local t = table.pack(...)
  return t.n, table.unpack(t, 1, t.n)
end

local function apply(fn, ...)
  return fn(...)
end

print(sum(1, 2, 3, 4))
print(pack_all("a", nil, "c"))
print(apply(math.max, 3, 9, 2))
