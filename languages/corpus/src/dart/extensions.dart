extension StringCase on String {
  String get capitalized => isEmpty ? this : this[0].toUpperCase() + substring(1);

  String truncate(int max, {String ellipsis = '…'}) =>
      length <= max ? this : '${substring(0, max)}$ellipsis';
}

extension NumberRange on int {
  Iterable<int> to(int end, [int step = 1]) sync* {
    for (var i = this; i <= end; i += step) yield i;
  }

  bool get isEvenNumber => this % 2 == 0;
}

extension type UserId(int value) {
  bool get isValid => value > 0;
}

typedef Predicate<T> = bool Function(T value);
typedef Json = Map<String, dynamic>;

void main() {
  print('hello'.capitalized);
  print('a long sentence'.truncate(6));
  print(1.to(10, 3).where((n) => n.isEvenNumber).toList());
  Predicate<int> positive = (n) => n > 0;
  print(positive(UserId(4).value));
}
