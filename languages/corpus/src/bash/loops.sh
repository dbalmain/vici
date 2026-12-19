while IFS= read -r line; do
    [[ -z $line || $line == \#* ]] && continue
    key=${line%%=*}
    value=${line#*=}
    echo "$key -> $value"
done < config.env

for dir in /usr/{bin,local/bin}; do
    for exe in "$dir"/*; do
        [[ -x $exe ]] || continue
        echo "${exe##*/}"
    done | head -3
done

n=0
while true; do
    (( n++ >= 3 )) && break
done

for i in $(seq 1 3); do echo $i; done
for word in alpha beta; do echo "$word"; done; echo end
