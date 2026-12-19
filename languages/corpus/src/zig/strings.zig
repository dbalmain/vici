const plain = "tab\there, quote \" and newline\n";
const unicode = "caf\u{e9} \x41";
const ch = 'z';
const escaped = '\'';
const multi =
    \\first line
    \\second line with "quotes"
;
const numbers = .{ 42, 0x2A, 0o52, 0b101010, 1_000_000, 3.14, 1e10, 0x1p-2 };
const flags = .{ true, false, null, undefined };
