# Destructuring and its alternatives.
. as [$first, [$second], {deep: $third}]
| . as {name: $name, $id, "full name": $full, ("k" + "ey"): $key, $tags: [$tag]}
| .[] as [$a] ?// {a: $a} ?// $a
| {
    $first,
    $__loc__,
    second: $second,
    "third": $third,
    "\($name)-id": $id,
    (.key | tostring): $key,
    @base64 "x": 1,
    if: 1,
    and: 2,
    name,
    "quoted",
    full: $full | ascii_downcase,
    neg: -1,
    sum: (1 + 2),
    a: $a,
    tag: $tag
  }
