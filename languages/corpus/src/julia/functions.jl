add(a, b) = a + b

function kw(x; scale = 1, offset::Int = 0)
    return x * scale + offset
end

function varargs(xs...; kwargs...)
    length(xs), length(kwargs)
end

square = x -> x^2
pair = (a, b) -> (b, a)

map([1, 2, 3]) do x
    x + 1
end

compose = sin ∘ cos
piped = [1, 2, 3] |> sum |> sqrt

f(x)::Float64 = float(x)

function outer()
    inner(y) = y * 2
    inner(21)
end

broadcasted = sin.([0.0, π / 2])
dotted = [1, 2] .+ [3, 4]
@. z = x * y + 1

Base.@kwdef struct Config
    verbose::Bool = false
    level::Int = 1
end

function pad(x::T = zero(T)) where {T}
    return x
end

double = x -> 2x
nt = (name = "n", kind = Int)
width = 3::Base.Int64
nthreads = Base.Threads.nthreads()
grid = [
    1 2
    3 4
]
