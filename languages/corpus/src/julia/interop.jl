ccall(:clock, Int32, ())
len = ccall((:strlen, "libc"), Csize_t, (Cstring,), "hello")
ptr = Ref{Cint}(0)
GC.@preserve ptr unsafe_load(Base.unsafe_convert(Ptr{Cint}, ptr))

Threads.@threads for i in 1:4
    println(Threads.threadid())
end

task = @async begin
    sleep(0.01)
    :done
end
wait(task)

ch = Channel{Int}(2)
put!(ch, 1)
take!(ch)

open("out.txt", "w") do io
    write(io, "data\n")
end
