package com.example.orders;

public record Money(long cents) implements Comparable<Money> {
    public static final Money ZERO = new Money(0);

    public Money {
        if (cents < 0) {
            throw new IllegalArgumentException("negative amount");
        }
    }

    public Money plus(Money other) {
        return new Money(cents + other.cents);
    }

    @Override
    public int compareTo(Money other) {
        return Long.compare(cents, other.cents);
    }
}

public record LineItem(String sku, int quantity, Money unit) {
    public LineItem {
        if (quantity < 1) {
            throw new IllegalArgumentException("quantity");
        }
    }

    public Money extended() {
        return new Money(unit.cents() * quantity);
    }
}
