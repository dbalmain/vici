package com.example.orders;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

@Retention(RetentionPolicy.RUNTIME)
@Target({ElementType.TYPE_USE, ElementType.METHOD, ElementType.FIELD})
public @interface NonNull {
    String message() default "null";
}

public final class Labels {
    @NonNull
    private String title = "order";

    java.lang.@NonNull String qualified;

    @NonNull
    public String title() {
        return title;
    }

    public void rename(@NonNull String next, @NonNull String @NonNull [] previous) {
        title = next;
        if (previous.length > 0) {
            title = previous[0];
        }
    }
}
