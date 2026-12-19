//! A small program and its entry point.
const std = @import("std");

/// Greets whoever is named on the command line.
pub fn main() !void {
    const stdout = std.io.getStdOut().writer();
    var args = std.process.args();
    _ = args.skip();
    const name = args.next() orelse "world";
    try stdout.print("Hello, {s}!\n", .{name});
}
