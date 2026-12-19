local Vec = {}
Vec.__index = Vec

local function vec(x, y)
  return setmetatable({ x = x, y = y }, Vec)
end

Vec.__add = function(a, b) return vec(a.x + b.x, a.y + b.y) end
Vec.__sub = function(a, b) return vec(a.x - b.x, a.y - b.y) end
Vec.__mul = function(a, k) return vec(a.x * k, a.y * k) end
Vec.__eq = function(a, b) return a.x == b.x and a.y == b.y end
Vec.__len = function(v) return math.sqrt(v.x ^ 2 + v.y ^ 2) end
Vec.__tostring = function(v) return "(" .. v.x .. ", " .. v.y .. ")" end

local a, b = vec(3, 4), vec(1, 2)
print(tostring(a + b), #a, a == b, (a - b) * 2)
