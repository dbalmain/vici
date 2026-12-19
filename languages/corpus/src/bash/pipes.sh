ps aux | grep -v grep | awk '{print $2}' | sort -n | head -5
find . -name '*.log' -mtime +7 -print0 | xargs -0 rm -f
cmd > out.txt 2> err.txt
cmd >> out.txt 2>&1
cmd &> all.txt
cmd < input.txt > output.txt
cmd 2>/dev/null || true
exec 3> /tmp/fd3
echo "to fd3" >&3
exec 3>&-
diff <(sort a.txt) <(sort b.txt)
tee >(gzip > log.gz) < input.log
make && make test || echo "failed"
sleep 10 &
wait $!
time (sleep 1; echo done)
{ echo grouped; echo output; } > group.txt
! grep -q error log.txt
coproc worker { cat; }
