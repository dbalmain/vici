package com.example.orders;

import com.example.orders.Money;
import static com.example.orders.Money.ZERO;
import java.util.*;

public final class Checkout {
    private final List<String> items = new ArrayList<>();

    public void add(String sku) {
        items.add(sku);
    }

    public Money total(Map<String, Money> prices) {
        Money sum = ZERO;
        for (String sku : items) {
            sum = sum.plus(prices.getOrDefault(sku, ZERO));
        }
        return sum;
    }
}
