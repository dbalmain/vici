echo 'single quotes keep $HOME and \n literally'
echo "double quotes expand $HOME and \"escape\" quotes"
echo $'ANSI-C quoting: tab\there\nnewline \x41'
echo $"locale string"
echo "nested $(echo "inner $(echo deepest)") done"
echo "arithmetic $((1 + 2)) inside"
echo "it's" 'say "hi"' "mixed"'concat'
echo plain\ word\ with\ escaped\ spaces
echo "multi
line string"
msg="tab	inside"
printf '%-10s|%5d\n' "$msg" 42
