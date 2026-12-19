module Geometry

using LinearAlgebra
using Statistics: mean, median
import Base: +, show
import ..Parent.Child

export Vec2, norm2

struct Vec2
    x::Float64
    y::Float64
end

+(a::Vec2, b::Vec2) = Vec2(a.x + b.x, a.y + b.y)
norm2(v::Vec2) = sqrt(v.x^2 + v.y^2)

include("helpers.jl")

baremodule Inner
end

end

import LinearAlgebra as LA
using .Geometry: Vec2 as V
public helper

function counter()
    for outer k in 1:3
        k > 2 && break
    end
    k
end

buf = zeros(3)
buf .= 1.0
nothing_typed(::Type{Int}) = 0
