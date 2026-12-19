let numbers = [5, 3, 8, 1, 9]

let sorted = numbers.sorted { $0 < $1 }
let doubled = numbers.map { value in value * 2 }
let evens = numbers.filter({ (n: Int) -> Bool in n % 2 == 0 })
let total = numbers.reduce(0, +)

func makeCounter() -> () -> Int {
    var count = 0
    return {
        count += 1
        return count
    }
}

func retry(times: Int, _ body: @escaping () throws -> Void) rethrows {
    for _ in 0..<times {
        try body()
    }
}

final class Loader {
    var onDone: ((String) -> Void)?

    func start() {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.onDone?("done")
        }
    }
}

let counter = makeCounter()
_ = counter()
print(sorted, doubled, evens, total, counter())
