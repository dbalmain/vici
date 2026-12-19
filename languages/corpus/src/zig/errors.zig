const std = @import("std");

const ParseError = error{
    Empty,
    Overflow,
    InvalidChar,
};

fn parseDigit(c: u8) ParseError!u8 {
    if (c < '0' or c > '9') return error.InvalidChar;
    return c - '0';
}

fn parse(text: []const u8) (ParseError || std.mem.Allocator.Error)!u32 {
    if (text.len == 0) return ParseError.Empty;
    var total: u32 = 0;
    for (text) |c| {
        const digit = parseDigit(c) catch |err| return err;
        total = std.math.mul(u32, total, 10) catch return error.Overflow;
        total += digit;
    }
    return total;
}

fn cleanup(allocator: std.mem.Allocator) !void {
    const buffer = try allocator.alloc(u8, 16);
    defer allocator.free(buffer);
    errdefer std.log.err("failed", .{});
    _ = parse(buffer) catch unreachable;
}
