ints = (1, -2, 1_000_000, 0x1f, 0o17, 0b1010)
floats = (1.0, .5, 1e10, 2.5e-3, 1f0, 0x1p4)
specials = (Inf, NaN, π, ℯ, true, false, nothing, missing)
complex_n = 3 + 4im
rational = 3 // 4
big = big"123456789012345678901234567890"
juxtaposed = 2x + 3y^2
ops = (1 ÷ 2, 5 % 3, 2^10, ~0x0f, 3 & 5, 3 | 5, 3 ⊻ 5, 1 << 3, 8 >> 1, -8 >>> 1)
cmp = (1 < 2 <= 3, 1 ≠ 2, 2 ≥ 1, 1 === 1, [1] !== [1])
logic = !true || false && true
x += 1; x -= 1; x *= 2; x /= 2
y = x′ = 1
transpose_m = m'
