package com.example.orders;

public sealed interface Shape permits Circle, Rectangle, Polygon {
    double area();
}

public record Circle(double radius) implements Shape {
    public Circle {
        if (radius < 0) {
            throw new IllegalArgumentException("radius");
        }
    }

    @Override
    public double area() {
        return Math.PI * radius * radius;
    }
}

public final class Rectangle implements Shape {
    private final double width;
    private final double height;

    public Rectangle(double width, double height) {
        this.width = width;
        this.height = height;
    }

    @Override
    public double area() {
        return width * height;
    }
}

public non-sealed class Polygon implements Shape {
    private final int sides;

    public Polygon(int sides) {
        this.sides = sides;
    }

    @Override
    public double area() {
        return sides;
    }
}
