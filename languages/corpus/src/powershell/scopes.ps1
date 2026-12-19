$script:retries = 3
$env:PATH = "$env:PATH"

foreach ($item in $list) {
    Write-Output $item
}

$double = {
    param($x)
    $x * 2
}
& $double 4
