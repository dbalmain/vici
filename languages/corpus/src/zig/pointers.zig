fn pointers() void {
    var x: u32 = 5;
    const ptr: *u32 = &x;
    ptr.* += 1;
    const many: [*]const u8 = "abc";
    const sentinel: [:0]const u8 = "abc";
    const slice: []const u8 = sentinel[0..2];
    const aligned: *align(8) u64 = undefined;
    const vol: *volatile u32 = @ptrFromInt(0x1000);
    const opt: ?*u32 = null;
    const arr = [_]u8{ 1, 2, 3 };
    const matrix: [2][2]f32 = .{ .{ 1, 0 }, .{ 0, 1 } };
    _ = .{ many, slice, aligned, vol, opt, arr, matrix };
    if (opt) |p| p.* = 0;
    const unwrapped = opt.?;
    _ = unwrapped;
}

fn copy(noalias dst: []u8, noalias src: []const u8) void {
    @memcpy(dst[0..src.len], src);
}
