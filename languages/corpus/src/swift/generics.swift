struct Stack<Element> {
    private var items: [Element] = []

    mutating func push(_ item: Element) {
        items.append(item)
    }

    mutating func pop() -> Element? {
        items.popLast()
    }

    var top: Element? { items.last }
}

extension Stack: CustomStringConvertible where Element: CustomStringConvertible {
    var description: String {
        items.map(\.description).joined(separator: ", ")
    }
}

func largest<T: Comparable>(_ values: [T]) -> T? {
    values.max()
}

func merge<C1: Collection, C2: Collection>(_ a: C1, _ b: C2) -> [C1.Element]
    where C1.Element == C2.Element {
    Array(a) + Array(b)
}

protocol Container {
    associatedtype Item
    var count: Int { get }
    subscript(i: Int) -> Item { get }
}

var stack = Stack<Int>()
stack.push(1)
stack.push(2)
print(stack, largest([3, 7, 5]) ?? 0, merge([1], [2, 3]))
