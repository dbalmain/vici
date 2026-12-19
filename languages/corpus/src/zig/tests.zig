const std = @import("std");
const expect = std.testing.expect;

test "addition" {
    try expect(1 + 1 == 2);
}

test addition {
    const allocator = std.testing.allocator;
    var list = std.ArrayList(u8).init(allocator);
    defer list.deinit();
    try list.append('x');
    try std.testing.expectEqualStrings("x", list.items);
}

test {
    std.testing.refAllDecls(@This());
}
