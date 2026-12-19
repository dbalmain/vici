#!/bin/bash
echo "${#}" "${!}" "${=}" "${##}" "${!#}"
echo "${path##*/}" "${path#*/}" "${name%%.*}" "${x//a/b}" "${x/#a/b}" "${x:-$(date)}"
echo ${var:-(a b)} ${var:+word here} ${arr[@]} ${!prefix*} ${x?err} ${#arr[@]}
echo {1..10} {a..z} {01..5} x{1..3}y
cat <<-EOF
	indented $HOME ${USER} $(whoami)
	EOF
cat <<'RAW'
no $expansion here \$ $
RAW
cat <<"Q" <<END2
first
Q
second $x
END2
cat <<E\OF
body
EOF
cat << EOF | tr a-z A-Z
$1 cost $
trailing\
EOF
cat <<X
X
f() { cat <<EOF
  nested
EOF
}
echo a`echo b` c`d`e "q\"x"\\y a\"b
[[ $x =~ ^[0-9]+(\.[0-9]+)?$ ]] && echo num
[[ $x =~ a\ b ]] || [[ $y =~ "lit" ]] || [[ $z =~ $re ]]
[[ $x == @(foo|bar)* ]] && [[ $y != !(*.txt) ]] && [[ $z == +([0-9]) ]]
[[ -f $a && ! -d $b || $c -nt $d ]]
[[ $a == a\ b ]] && [[ $b == -x ]]
case $1 in
  -h|--help) usage ;;
  *.tar.gz|*.tgz) tar xzf "$1" ;;
  [0-9]*) n ;;
  esac) e ;;
  @(a|b)) ab ;;
  *) other ;;
esac
x=$ y="$" z=$
echo ${x/\//_} ${p//[^a-z]/} ${s/%.c/.o}
arr+=(one) n+=1 declare -A m=([k]=v) 2>/dev/null 3<in 1>&2
echo $(( 1 + 2 )) $((x<<2)) <(ls) >(cat)
