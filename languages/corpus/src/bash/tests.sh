file=/etc/passwd
if [[ -f $file && -r $file ]]; then echo readable; fi
if [[ $file == /etc/* ]]; then echo "in etc"; fi
if [[ $file =~ ^/([a-z]+)/ ]]; then echo "${BASH_REMATCH[1]}"; fi
if [[ ! -z "$file" || -n $HOME ]]; then echo set; fi
if [ "$#" -ne 2 ] && [ -z "${DEBUG:-}" ]; then echo "two args"; fi
if test -x /bin/sh -a -d /tmp; then echo ok; fi
[[ 3 -lt 5 ]] && echo less
(( 10 > 3 )) && echo greater
if [[ -e a.txt -nt b.txt ]]; then echo newer; fi
