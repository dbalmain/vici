void main() {
  final numbers = [1, 2, 3, 4, 5];
  final squares = [for (final n in numbers) n * n];
  final odds = {for (final n in numbers) if (n.isOdd) n};
  final lookup = <String, int>{'one': 1, 'two': 2, ...{'three': 3}};
  final maybe = <int>[?null, 4];
  final nested = [
    ...numbers.take(2),
    if (numbers.length > 3) 99 else -1,
  ];

  final total = numbers.fold<int>(0, (sum, n) => sum + n);
  final words = ['delta', 'alpha', 'charlie']..sort((a, b) => a.compareTo(b));
  final grouped = <bool, List<int>>{};
  for (final n in numbers) {
    grouped.putIfAbsent(n.isEven, () => []).add(n);
  }

  print('$squares $odds $lookup $maybe $nested $total $words $grouped');
  print(lookup.entries.map((e) => '${e.key}=${e.value}').join(', '));
}
