# Slow logs under C:\logs, then the names of busy processes.

Get-ChildItem -Path C:\logs -Filter *.log |
    Where-Object { $_.Length -gt 1kb } |
    ForEach-Object { $_.FullName }

Get-Process |
    Where-Object { $_.CPU -gt 10 } |
    ForEach-Object { $PSItem.ProcessName }
