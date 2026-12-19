local int = 42
local neg = -17
local float = 3.14159
local exp = 6.02e23
local small = 1e-9
local hex = 0xff
local hexfloat = 0x1.8p3
local big = math.maxinteger

print(7 // 2, 7 % 3, 2 ^ 10, 7 / 2)
print(0xF0 & 0x3C, 0xF0 | 0x0F, 0xF0 ~ 0xFF, ~0, 1 << 8, 256 >> 4)
print(math.type(int), math.type(float), math.tointeger(8.0))
print(int, neg, float, exp, small, hex, hexfloat, big)
