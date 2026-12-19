mixin Logging {
  final List<String> _log = [];

  void log(String message) => _log.add('[${runtimeType}] $message');
  List<String> get history => List.unmodifiable(_log);
}

mixin Validating on Model {
  bool validate() => fields.values.every((v) => v != null);
}

abstract class Model {
  Map<String, Object?> get fields;
}

class User extends Model with Logging, Validating {
  String? name;
  int age;

  User(this.name, {this.age = 0});

  @override
  Map<String, Object?> get fields => {'name': name, 'age': age};
}

abstract interface class Repository<T extends Model> {
  Future<T?> find(String id);
  Future<void> save(T item);
}

void main() {
  final user = User('Ada', age: 36)..log('created');
  print(user.validate());
  print(user.history);
}
