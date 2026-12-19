class Animal {
    let name: String
    private(set) var sound: String

    init(name: String, sound: String = "...") {
        self.name = name
        self.sound = sound
    }

    convenience init() {
        self.init(name: "Unknown")
    }

    func speak() -> String {
        "\(name) says \(sound)"
    }

    deinit {
        print("\(name) is gone")
    }
}

final class Dog: Animal {
    override init(name: String, sound: String = "Woof") {
        super.init(name: name, sound: sound)
    }

    override func speak() -> String {
        super.speak() + "!"
    }
}

let dog = Dog(name: "Rex")
print(dog.speak())
