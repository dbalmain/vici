protocol Identifiable {
    associatedtype ID: Hashable
    var id: ID { get }
}

protocol Describable {
    func describe() -> String
}

extension Describable {
    func describe() -> String { "\(Self.self)" }
}

struct Item: Identifiable, Describable, Hashable {
    let id: UUID
    var title: String
    lazy var slug: String = title.lowercased()
    static var count = 0

    nonisolated func hash(into hasher: inout Hasher) {
        hasher.combine(id)
    }
}

@propertyWrapper
struct Clamped<Value: Comparable> {
    private var value: Value
    let range: ClosedRange<Value>

    init(wrappedValue: Value, _ range: ClosedRange<Value>) {
        self.range = range
        self.value = min(max(wrappedValue, range.lowerBound), range.upperBound)
    }

    var wrappedValue: Value {
        get { value }
        set { value = min(max(newValue, range.lowerBound), range.upperBound) }
    }
}

struct Volume {
    @Clamped(0...10) var level = 5
}

fileprivate let items: Set<Item> = []
public typealias Catalog = [Item.ID: Item]
