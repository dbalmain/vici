package com.example.orders;

import java.util.List;

public final class Bounds {
    public <T extends Comparable<? super T>> T max(T left, T right) {
        return left.compareTo(right) >= 0 ? left : right;
    }

    public void copy(List<? extends Number> source, List<? super Integer> target) {
        for (Number value : source) {
            if (value instanceof Integer boxed) {
                target.add(boxed);
            }
        }
    }
}
