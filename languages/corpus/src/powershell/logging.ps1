function Watch-Log {
    param(
        [string]$Path
    )
    begin {
        $count = 0
        $out = Join-Path $env:TEMP 'watch.log'
    }
    process {
        $count += 1
        Get-Content $Path 2>&1 > $out
    }
    end {
        Write-Output $count
    }
}
