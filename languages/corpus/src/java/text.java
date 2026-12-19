package com.example.orders;

public final class Notices {
    public String shipped(String name, long orderId) {
        String body = """
            Hello %s,
            order %d has left the warehouse.
            Track it from the account page.
            """.formatted(name, orderId);
        String escaped = "line\nbreak\u0041quote\"";
        char mark = '\n';
        return body + escaped + mark;
    }

    public long figures() {
        long thousands = 1_000L;
        int hex = 0xFF_0A;
        int bits = 0b1010_0101;
        int mode = 0755;
        double small = 1.5e-2;
        float hexFloat = 0x1.0p4f;
        double leadingDot = .5d;
        return thousands + hex + bits + mode + (long) (small + hexFloat + leadingDot);
    }
}
