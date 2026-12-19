v = [1, 2, 3]
m = [1 2; 3 4]
t = (1, "two", 3.0)
nt = (name = "x", value = 1)
d = Dict(:a => 1, :b => 2)
s = Set([1, 2, 2])
r = 1:2:9
squares = [x^2 for x in 1:5 if isodd(x)]
gen = (x * y for x in 1:3, y in 1:3)
first_two = v[1:2]
last_one = v[end]
col = m[:, 1]
typed = Int[]
push!(typed, 4)
matrix = zeros(Float64, 3, 3)
matrix[2, 3] = 1.5
splat = max(v...)
a, b = b, a
