abstract type Shape end

struct Point{T<:Real}
    x::T
    y::T
end

mutable struct Circle <: Shape
    center::Point{Float64}
    radius::Float64
end

struct Square <: Shape
    side::Float64
    Square(side) = side < 0 ? error("negative side") : new(side)
end

primitive type Flag8 8 end

const IntOrNothing = Union{Int, Nothing}

area(c::Circle) = π * c.radius^2
area(s::Square) = s.side^2

function Base.show(io::IO, p::Point)
    print(io, "Point(", p.x, ", ", p.y, ")")
end

Point(x::T) where {T} = Point{T}(x, zero(T))

shapes = Shape[Circle(Point(0.0, 0.0), 1.0), Square(2.0)]
total = sum(area, shapes)

struct Square
    side::Float64
    Square(sd::Float64) = new(sd)
end

struct Box
    value
end
