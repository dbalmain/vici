package com.example.orders;

/**
 * A priced line on an order.
 *
 * @param sku warehouse code
 * @param quantity how many were asked for
 * @see OrderStatus
 */
public record NotedItem(String sku, int quantity) {
    /**
     * Rejects an empty code.
     *
     * @throws IllegalArgumentException when {@code sku} is blank
     * @return nothing; this is the compact constructor
     */
    public NotedItem {
        // Quantity may be zero for a cancelled line.
        if (sku == null || sku.isBlank()) {
            throw new IllegalArgumentException("sku");
        }
        /* Keep the raw code; display formatting happens later. */
    }
}
