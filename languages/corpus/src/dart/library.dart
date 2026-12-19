library shop.pricing;

export 'src/money.dart' show Money, Currency;
import 'package:meta/meta.dart';
import 'src/tax.dart' deferred as tax;

part 'pricing_rules.dart';

const defaultCurrency = 'EUR';
final _cache = Expando<double>('price');

@immutable
class Price {
  final int cents;
  final String currency;

  const Price(this.cents, [this.currency = defaultCurrency]);

  factory Price.parse(String text) {
    final parts = text.split(' ');
    return Price((double.parse(parts[0]) * 100).round(), parts[1]);
  }

  Price operator +(Price other) => Price(cents + other.cents, currency);

  @visibleForTesting
  static Price zero() => const Price(0);

  Future<Price> withTax() async {
    await tax.loadLibrary();
    return Price((cents * tax.rate).round(), currency);
  }
}
