import 'dart:math' as math;

/// A closed family of shapes.
sealed class Shape {
  const Shape();
  double get area;
}

final class Circle extends Shape {
  final double radius;
  const Circle(this.radius);

  @override
  double get area => math.pi * radius * radius;
}

final class Rect extends Shape {
  final double width, height;
  const Rect({required this.width, required this.height});

  Rect.square(double side) : this(width: side, height: side);

  @override
  double get area => width * height;

  @override
  String toString() => 'Rect($width x $height)';
}

void main() {
  final shapes = <Shape>[const Circle(1.5), Rect.square(2), const Rect(width: 3, height: 1)];
  for (final shape in shapes) {
    print('${shape.runtimeType}: ${shape.area.toStringAsFixed(2)}');
  }
}
