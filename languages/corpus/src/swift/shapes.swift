import Foundation

/// A shape with an area.
protocol Shape {
    var area: Double { get }
    func scaled(by factor: Double) -> Self
}

struct Circle: Shape {
    let radius: Double

    var area: Double { .pi * radius * radius }

    func scaled(by factor: Double) -> Circle {
        Circle(radius: radius * factor)
    }
}

struct Rectangle: Shape, Equatable {
    var width: Double
    var height: Double

    var area: Double {
        get { width * height }
    }

    func scaled(by factor: Double) -> Rectangle {
        Rectangle(width: width * factor, height: height * factor)
    }
}

let shapes: [any Shape] = [Circle(radius: 1.5), Rectangle(width: 2, height: 3)]
for shape in shapes {
    print("\(type(of: shape)): \(String(format: "%.2f", shape.area))")
}
