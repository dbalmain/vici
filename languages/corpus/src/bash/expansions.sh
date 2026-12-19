name="world"
path="/usr/local/bin/tool.tar.gz"
echo "${name}"
echo "${name:-default}" "${name:=assigned}" "${name:+alt}" "${name:?unset}"
echo "${#name}" "${name^^}" "${name,,}" "${name:1:3}"
echo "${path##*/}" "${path%%.*}" "${path#*/}" "${path%.gz}"
echo "${path/local/opt}" "${path//\//_}"
arr=(one two three)
echo "${arr[0]}" "${arr[@]}" "${#arr[@]}" "${!arr[@]}"
declare -A colors=([red]="#f00" [green]="#0f0")
echo "${colors[red]}" "${!colors[@]}"
ref=name
echo "${!ref}"
echo $HOME $1 $@ $# $? $$ $! $0 $-
echo "$(( 2 ** 10 + 3 * (4 - 1) ))"
let "x = 5 * 2"
(( x++ ))
echo $x
echo `date`
echo $(ls | wc -l)
echo ~ ~/docs
echo {a,b,c} {1..5} file{01..03}.txt
