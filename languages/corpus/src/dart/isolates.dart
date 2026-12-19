import 'dart:isolate';

Future<int> sumInBackground(List<int> numbers) {
  return Isolate.run(() => numbers.fold(0, (a, b) => a + b));
}

class Worker {
  late final SendPort _commands;
  final ReceivePort _responses = ReceivePort();

  static Future<Worker> spawn() async {
    final worker = Worker._();
    await Isolate.spawn(_entry, worker._responses.sendPort);
    worker._commands = await worker._responses.first as SendPort;
    return worker;
  }

  Worker._();

  static void _entry(SendPort reply) {
    final inbox = ReceivePort();
    reply.send(inbox.sendPort);
    inbox.listen((message) => print('worker got $message'));
  }

  void send(Object message) => _commands.send(message);
}

Future<void> main() async {
  print(await sumInBackground(List.generate(100, (i) => i)));
  final worker = await Worker.spawn();
  worker.send('hello');
}
