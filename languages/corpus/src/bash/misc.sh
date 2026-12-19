: "${CONFIG:=/etc/app.conf}"
source ./lib.sh
. ./other.sh
eval "echo \$HOME"
alias ll='ls -la'
shopt -s nullglob globstar
set -o pipefail
echo **/*.md ?.txt [abc]*.sh
echo -e "\033[1;32mgreen\033[0m"
printf '%s\n' "$((16#ff))" "$((2#1010))" "$((8#17))"
x=$(( 0x1F + 010 ))
[[ $x -gt 0 ]]; echo $?
echo "${x}th" '#not a comment' # a comment
wait
exit 0
