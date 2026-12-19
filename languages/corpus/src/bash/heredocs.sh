cat <<EOF2
Hello, $USER
Today is $(date +%A).
EOF2

cat <<'RAW'
No $expansion here, nor $(commands).
RAW

cat <<-INDENTED
	tabs are stripped
	from each line
	INDENTED

python3 - <<"PY"
print("quoted delimiter")
PY

mysql -u root <<SQL | grep -v Warning
SELECT * FROM users WHERE name = '${name}';
SQL

read -r first rest <<< "one two three"
wc -c <<< "$first"
