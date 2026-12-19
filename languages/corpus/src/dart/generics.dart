class Box<T> {
  final T value;
  const Box(this.value);

  Box<R> map<R>(R Function(T) transform) => Box(transform(value));
}

class Pair<A, B> {
  final A first;
  final B second;
  Pair(this.first, this.second);
}

T maxOf<T extends Comparable<T>>(List<T> items) {
  var best = items.first;
  for (final item in items.skip(1)) {
    if (item.compareTo(best) > 0) best = item;
  }
  return best;
}

class Cache<K, V> {
  final _store = <K, V>{};

  V putIfMissing(K key, V Function() create) => _store.putIfAbsent(key, create);
  V? operator [](K key) => _store[key];
  void operator []=(K key, V value) => _store[key] = value;
}

void main() {
  final box = Box(21).map((n) => n * 2);
  final pair = Pair<String, int>('answer', box.value);
  final cache = Cache<String, int>()..['a'] = 1;
  print('${pair.first} ${pair.second} ${maxOf([3, 9, 4])} ${cache['a']}');
}
