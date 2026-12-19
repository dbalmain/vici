-- Long brackets at several levels, and near misses.
local a = [==[ holds ]] and ]=] but ends here ]==]
local b = [[]]
local c = [=[
]=]
local t = { [1] = "one", [ [[key]] ] = 2 }
print(t[1], t[ [[key]] ])
--[==[ a level-2 comment with ]] and ]=] inside ]==]
--[ not a block comment
--[=x not one either
--[[]]
local d = [[ trailing ]=] then ]] .. "x"
--[=[ unterminated at end of file
