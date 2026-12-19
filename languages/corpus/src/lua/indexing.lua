local f = { g = function() return 1 end }
local x = {}
local key = "k"

x[f.g()] = 1
x.y = f.g()
x.y.z = 2
local t = { [key] = 1, key = 2, [f.g()] = 3 }
