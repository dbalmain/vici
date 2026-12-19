# A line comment.
set(x 1) # a trailing comment

#[[ A bracket comment
spanning lines. ]]
#[==[ A level-2 bracket comment with ]] and ]=] inside. ]==]
message(STATUS #[[inline]] "after an inline bracket comment")

set(script [[
echo "no ${expansion} here"
]])
set(level1 [=[ contains ]] but ends here ]=])
set(empty [[]])
file(WRITE out.txt [==[
line one ]=]
line two
]==])
#not a [[bracket]] comment because the hash is not followed by brackets
#[=x not a bracket opener either
set(x#[[inline]] 1)
