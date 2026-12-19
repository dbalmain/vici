const std = @import("std");

pub const Point = struct {
    x: f32,
    y: f32 = 0,

    pub fn init(x: f32, y: f32) Point {
        return .{ .x = x, .y = y };
    }

    pub fn length(self: Point) f32 {
        return @sqrt(self.x * self.x + self.y * self.y);
    }
};

const Packed = packed struct(u8) {
    flag: bool,
    level: u7,
};

test "point length" {
    const p = Point.init(3, 4);
    try std.testing.expectEqual(@as(f32, 5), p.length());
    const q = Packed{ .flag = true, .level = 3 };
    _ = q;
}

fn walk(n: *Self.Node, s: *Build.Step) void {
    _ = n;
    _ = s;
}
