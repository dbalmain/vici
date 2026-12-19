#!/bin/sh
count=0
while [ "$count" -lt 5 ]; do
    count=$((count + 1))
    if [ $((count % 2)) -eq 0 ]; then
        echo "even: $count"
    elif [ "$count" -eq 3 ]; then
        echo "three"
    else
        echo "odd: $count"
    fi
done

until test -f /tmp/ready; do
    sleep 1
    break
done

case "$1" in
    start|run)
        echo "starting"
        ;;
    stop)
        echo "stopping"
        ;;
    -h|--help)
        echo "usage: $0 {start|stop}"
        ;;
    *)
        echo "unknown: $1" >&2
        exit 2
        ;;
esac

for ((i = 0; i < 3; i++)); do
    echo "$i"
done

for f in *.txt; do
    [ -e "$f" ] || continue
    wc -l "$f"
done

select choice in yes no; do
    echo "$choice"
    break
done

for ((i = 0; i < 3; i--)); do
  [[ $file != /etc/* ]] && echo "${x?unset}" 2>&1 >| out.log
done
