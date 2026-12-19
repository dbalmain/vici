const c = @cImport({
    @cInclude("stdio.h");
});

extern "c" fn write(fd: c_int, buf: [*]const u8, count: usize) isize;

export fn add(a: c_int, b: c_int) callconv(.C) c_int {
    return a + b;
}

pub threadlocal var counter: u32 = 0;

pub extern var errno: c_int;

noinline fn slow() void {}

inline fn fast() void {}

pub usingnamespace @import("std").math;

fn syscall(number: usize) usize {
    return asm volatile ("syscall"
        : [ret] "={rax}" (-> usize),
        : [number] "{rax}" (number),
        : "rcx", "r11"
    );
}

const section_value: u32 linksection(".data") = 1;
