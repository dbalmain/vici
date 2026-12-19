package com.example.orders;

import java.util.List;
import java.util.function.Predicate;
import java.util.stream.Collectors;

public final class Pipelines {
    public List<String> skus(List<LineItem> items) {
        Predicate<LineItem> stocked = item -> item.quantity() > 0;
        return items.stream()
            .filter(stocked)
            .filter(item -> !item.sku().isBlank())
            .map(LineItem::sku)
            .map(String::toUpperCase)
            .sorted(String::compareTo)
            .collect(Collectors.toList());
    }

    public int totalQuantity(List<LineItem> items) {
        var sum = items.stream().map(LineItem::quantity).reduce(0, Integer::sum);
        Adder add = (left, right) -> left + right;
        return add.apply(sum, 0);
    }

    interface Adder {
        int apply(int left, int right);
    }
}
