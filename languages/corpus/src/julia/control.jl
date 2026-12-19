function classify(n::Integer)
    if n < 0
        :negative
    elseif n == 0
        :zero
    else
        :positive
    end
end

for i in 1:10
    i % 2 == 0 && continue
    println(i)
end

for (k, v) in pairs(Dict("a" => 1, "b" => 2))
    @show k v
end

i = 0
while true
    global i += 1
    i > 3 && break
end

result = try
    parse(Int, "abc")
catch err
    err isa ArgumentError ? -1 : rethrow()
finally
    println("done")
end

let a = 1, b = 2
    a + b
end

begin
    local t = 3
    t * 2
end

s = isempty(ARGS) ? "none" : first(ARGS)
