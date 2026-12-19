$name = 'Ada'
$count = 3
$msg = "hello $($name.ToUpper()) ($count)"
$raw = 'cost is $count'
$escaped = "line`nnext"
$letter = @"
Dear $name,

You have $($count) widgets.
"@
$literal = @'
Line with $name and "quotes".
'@
$formatted = 'hi {0}' -f $name
