fn operators(a: u32, b: u32) u32 {
    var c = a +% b;
    c -%= 1;
    c *|= 2;
    c <<= 1;
    c >>= 1;
    c |= a & b;
    c ^= ~a;
    const wrapped = a *% b +| c -| 1;
    const shifted = a <<| 3;
    const both = a > b and b != 0 or !(a == b);
    const arr = [_]u8{1} ++ [_]u8{2} ** 3;
    _ = .{ wrapped, shifted, both, arr };
    return c % 7 / 2;
}
