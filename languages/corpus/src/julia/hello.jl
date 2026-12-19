# A first program.
module Hello

export greet

const DEFAULT_NAME = "world"

"""
    greet(name)

Print a greeting for `name`.
"""
function greet(name::AbstractString = DEFAULT_NAME)
    println("Hello, $(name)!")
    return nothing
end

greet()
greet("Julia")

end # module
