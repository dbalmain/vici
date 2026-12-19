$ids = 1, 2, 3
$count = $ids[0]
$span = 1 .. $count
$batch = @(Get-Date)

$row = [pscustomobject]@{
    Name = 'Ada'
    Count = 2
    Tags = @('live', 'demo')
}

$index = @{
    Ada = $row
}
