package com.example.orders;

public enum OrderStatus {
    DRAFT(false) {
        @Override
        public OrderStatus next() {
            return PLACED;
        }
    },
    PLACED(true) {
        @Override
        public OrderStatus next() {
            return SHIPPED;
        }
    },
    SHIPPED(true),
    CANCELLED(false);

    private final boolean open;

    OrderStatus(boolean open) {
        this.open = open;
    }

    public boolean open() {
        return open;
    }

    public OrderStatus next() {
        return this;
    }
}
