void main() {
  const name = 'Dart';
  final single = 'single $name';
  final double = "double ${name.toUpperCase()}";
  final escaped = 'tab\tquote\'s and \u{1F600} and \$literal';
  final raw = r'raw \n stays $name';
  final multi = '''
Three single quotes,
with $name and ${1 + 2}.
''';
  final multiDouble = """
Three "double" quotes.
""";
  final rawMulti = r'''C:\path\to\file''';
  final adjacent = 'one ' 'two ' "three";
  final buffer = StringBuffer()
    ..write('a')
    ..writeAll(['b', 'c'], ',');
  print([single, double, escaped, raw, multi, multiDouble, rawMulti, adjacent, buffer]);
}
