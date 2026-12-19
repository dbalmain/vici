macro sayhello(name)
    return :(println("Hello, ", $name))
end

@sayhello "macro"

@time sleep(0.1)
@assert 1 + 1 == 2 "arithmetic"

ex = quote
    a = 1
    b = a + 1
end

sym = :symbol
expr = Meta.parse("1 + 2")
eval(expr)

@inline fast(x) = x + 1
@views slice = m[1, :]

function gen(x)
    @nospecialize x
    x
end
