enum Planet implements Comparable<Planet> {
  mercury(mass: 3.303e+23, radius: 2.4397e6),
  earth(mass: 5.976e+24, radius: 6.37814e6),
  jupiter(mass: 1.9e+27, radius: 7.1492e7);

  const Planet({required this.mass, required this.radius});

  final double mass;
  final double radius;

  static const double g = 6.67300e-11;

  double get surfaceGravity => g * mass / (radius * radius);

  @override
  int compareTo(Planet other) => mass.compareTo(other.mass);
}

enum Status { active, suspended, closed }

String describe(Status status) {
  switch (status) {
    case Status.active:
      return 'active';
    case Status.suspended:
    case Status.closed:
      return 'inactive';
  }
}

void main() {
  for (final planet in Planet.values) {
    print('${planet.name}: ${planet.surfaceGravity.toStringAsFixed(2)}');
  }
}
