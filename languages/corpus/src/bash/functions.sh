function greet {
    echo "hello, $1"
}

usage() {
    cat >&2 <<USAGE
usage: ${0##*/} [-v] [-o file] input
USAGE
    return 1
}

max() {
    local a=$1 b=$2
    if (( a > b )); then
        echo "$a"
    else
        echo "$b"
    fi
}

cleanup() {
    rm -rf "${TMPDIR:?}/work"
}
trap cleanup EXIT INT TERM

while getopts ":vo:" opt; do
    case $opt in
        v) verbose=1 ;;
        o) output=$OPTARG ;;
        \?) usage ;;
        :) echo "missing argument for -$OPTARG" >&2; exit 1 ;;
    esac
done
shift $((OPTIND - 1))

greet "${1:-stranger}"
result=$(max 3 7)
export RESULT=$result
unset verbose
