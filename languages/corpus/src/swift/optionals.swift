struct Address {
    var street: String?
    var city: String
}

struct Person {
    var name: String
    var address: Address?
}

func describe(_ person: Person?) -> String {
    guard let person else { return "nobody" }
    if let street = person.address?.street, !street.isEmpty {
        return "\(person.name) lives on \(street)"
    }
    let city = person.address?.city ?? "nowhere"
    return "\(person.name) lives in \(city)"
}

var maybe: Int? = nil
maybe = maybe.map { $0 + 1 } ?? 41
let forced: Int = maybe!
let implicitly: String! = "unwrapped"

switch maybe {
case .some(let value) where value > 40:
    print("big \(value)")
case .some:
    print("small")
case .none:
    print("none")
}
print(describe(Person(name: "Ada", address: nil)), forced, implicitly ?? "")
