fn List(comptime T: type) type {
    return struct {
        items: []T,
        len: usize = 0,

        const Self = @This();

        pub fn push(self: *Self, item: T) void {
            self.items[self.len] = item;
            self.len += 1;
        }
    };
}

fn max(comptime T: type, a: T, b: T) T {
    return if (a > b) a else b;
}

fn sum(values: anytype) @TypeOf(values[0]) {
    var total: @TypeOf(values[0]) = 0;
    inline for (values) |v| total += v;
    return total;
}

const table = blk: {
    var t: [16]u8 = undefined;
    for (&t, 0..) |*slot, i| slot.* = @intCast(i * i);
    break :blk t;
};

comptime {
    if (@sizeOf(usize) < 4) @compileError("too small");
}
