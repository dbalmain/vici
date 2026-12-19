package com.example.orders;

public final class Events {
    public String describe(Object event) {
        return switch (event) {
            case null -> "missing";
            case Integer n when n > 0 -> "count " + n;
            case Point(int x, int y) -> x + "," + y;
            case Box(Point(int x, int _)) -> "box@" + x;
            case String text -> text;
            case int code -> {
                yield "code " + code;
            }
            default -> "other";
        };
    }

    public void print(Object event) {
        if (event instanceof @NonNull String text && !text.isEmpty()) {
            System.out.println(text);
        } else if (event instanceof final Point(int x, int y)) {
            System.out.println(x + y);
        }
    }
}

record Point(int x, int y) {}

record Box(Point corner) {}
