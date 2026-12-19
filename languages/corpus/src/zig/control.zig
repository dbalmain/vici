fn classify(n: i32) []const u8 {
    if (n < 0) {
        return "negative";
    } else if (n == 0) {
        return "zero";
    } else {
        return "positive";
    }
}

fn count(limit: usize) usize {
    var i: usize = 0;
    var total: usize = 0;
    while (i < limit) : (i += 1) {
        if (i % 3 == 0) continue;
        if (total > 100) break;
        total += i;
    }
    outer: for (0..limit) |a| {
        for (0..limit) |b| {
            if (a * b > 50) break :outer;
        }
    }
    return total;
}

fn grade(score: u8) u8 {
    return switch (score) {
        90...100 => 'A',
        80...89 => 'B',
        else => 'F',
    };
}

fn maybe(value: ?u32) u32 {
    if (value) |v| return v;
    while (value) |v| : (value = null) {
        _ = v;
    }
    return value orelse 0;
}
