import 'dart:async';
import 'dart:convert';
import 'dart:io';

Future<Map<String, dynamic>> loadConfig(String path) async {
  final file = File(path);
  if (!await file.exists()) {
    throw FileSystemException('missing config', path);
  }
  final text = await file.readAsString();
  return jsonDecode(text) as Map<String, dynamic>;
}

Stream<int> countdown(int from) async* {
  for (var i = from; i >= 0; i--) {
    await Future<void>.delayed(const Duration(milliseconds: 100));
    yield i;
  }
}

Iterable<int> evens(int limit) sync* {
  for (var i = 0; i <= limit; i += 2) yield i;
}

Future<void> main() async {
  try {
    final config = await loadConfig('app.json');
    print(config['name'] ?? 'unnamed');
  } on FileSystemException catch (e) {
    stderr.writeln('error: ${e.message}');
  } finally {
    await for (final n in countdown(3)) {
      print(n);
    }
  }
  final timeout = Completer<String>();
  Timer(const Duration(seconds: 1), () => timeout.complete('done'));
  print(await timeout.future);
}
