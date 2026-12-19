class ValidationException implements Exception {
  final String field;
  final String message;
  ValidationException(this.field, this.message);

  @override
  String toString() => 'ValidationException($field): $message';
}

int parseAge(String input) {
  final value = int.tryParse(input);
  if (value == null) throw FormatException('not a number', input);
  if (value < 0) throw ValidationException('age', 'must not be negative');
  assert(value < 200, 'implausible age');
  return value;
}

void main() {
  for (final input in ['42', '-1', 'x']) {
    try {
      print(parseAge(input));
    } on FormatException catch (e, stack) {
      print('format: ${e.message}\n$stack');
    } on ValidationException catch (e) {
      print(e);
      rethrow;
    } catch (e) {
      print('other: $e');
    }
  }
}
