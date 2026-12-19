declare -i count=0
declare -r CONST="fixed"
declare -x EXPORTED=1
local_var=value
typeset -l lower="MiXeD"
readonly PI=3.14159
export PATH="$HOME/bin:$PATH"
FOO=bar BAZ=qux env | grep -E '^(FOO|BAZ)='
arr+=(four)
count+=1
IFS=: read -ra parts <<< "$PATH"
mapfile -t lines < /etc/hosts
printf -v padded '%05d' 42
unset 'arr[1]'
echo "${parts[@]}" "${lines[0]}" "$padded" "$count" "$lower"
