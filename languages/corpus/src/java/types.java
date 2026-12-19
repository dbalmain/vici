package com.example.orders;

import java.util.Comparator;
import java.util.List;

public interface Priced {
    Money price();

    default boolean dearerThan(Priced other) {
        return price().compareTo(other.price()) > 0;
    }
}

public final class Catalog {
    private final List<Priced> items;

    public Catalog(List<Priced> items) {
        this.items = items;
    }

    public Priced cheapest() {
        class ByPrice implements Comparator<Priced> {
            @Override
            public int compare(Priced left, Priced right) {
                return left.price().compareTo(right.price());
            }
        }
        return items.stream().min(new ByPrice()).orElseThrow();
    }

    public List<Priced> ranked() {
        List<Priced> copy = new java.util.ArrayList<>(items);
        copy.sort(new Comparator<Priced>() {
            @Override
            public int compare(Priced left, Priced right) {
                return right.price().compareTo(left.price());
            }
        });
        return copy;
    }

    public final class Entry implements Priced {
        private final String sku;
        private final Money price;

        Entry(String sku, Money price) {
            this.sku = sku;
            this.price = price;
        }

        public String sku() {
            return sku;
        }

        @Override
        public Money price() {
            return price;
        }
    }
}
