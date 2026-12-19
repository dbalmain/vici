module com.example.orders {
    requires java.base;
    requires transitive java.sql;
    requires static java.compiler;

    exports com.example.orders.api to com.example.orders.client;
    opens com.example.orders.internal;

    uses com.example.orders.api.Shipping;
    provides com.example.orders.api.Shipping with com.example.orders.internal.LocalShipping;
}
