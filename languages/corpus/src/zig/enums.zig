const Color = enum(u8) {
    red = 1,
    green,
    blue,

    pub fn isWarm(self: Color) bool {
        return switch (self) {
            .red => true,
            .green, .blue => false,
        };
    }
};

const Shape = union(enum) {
    circle: f64,
    square: f64,
    none,
};

fn area(shape: Shape) f64 {
    return switch (shape) {
        .circle => |r| 3.14159 * r * r,
        .square => |side| side * side,
        .none => 0,
    };
}

const Handle = opaque {
    pub fn close(self: *Handle) void {
        _ = self;
    }
};
