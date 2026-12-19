local name = "world"
local greeting = 'hello, ' .. name .. "!\n"
local escaped = "tab\tquote\"backslash\\ unicode \u{48} byte \65 hex \x41"
local skip = "line one \z
              line two"

local poem = [[
Roses are red,
  violets are blue.
]]

local nested = [==[
contains ]] and [[ without closing
]==]

local csv = "id,name,score"
for field in csv:gmatch("[^,]+") do
  io.write(field, " ")
end

local date = "2026-11-29"
local y, m, d = date:match("(%d+)-(%d+)-(%d+)")
print(greeting, escaped, skip, #poem, nested, y, m, d)
print(("%5.2f|%-8s|%q"):format(math.pi, "left", "quoted"))
print(string.rep("=", 20), ("abc"):byte(1, -1))
