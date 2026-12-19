import 'package:meta/meta.dart' as meta show required, immutable;
import 'src/config.dart' as pkg show publicValue hide hiddenValue;
export 'src/api.dart' show publicFunction;

const config = Object();
const flag = true;

class Meta {
  const Meta(Object a, Object b, {bool flag = false});
}

@Meta(config, Meta, flag: flag)
@meta.immutable
@pkg.Annotation()
@override
class Widget {
  int x = 0;

  void update(int n) {
    x ~/= 2;
    x %= 3;
    x <<= 1;
    x >>= 1;
    x >>>= 1;
    x &= n;
    x ^= n;
    x |= n;
  }
}
