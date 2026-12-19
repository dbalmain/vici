function Select-Keep {
    param(
        [string]$Name,
        [string[]]$Tags,
        [int]$Count
    )
    if ($Name -eq 'Ada' -and ($Name -like 'A*' -or $Name -match '^A')) {
        if ($Tags -contains 'live' -and -not ($Name -eq $null)) {
            return 'keep'
        }
    } elseif ($Count -gt 10 -and $Count -le 20) {
        return 'many'
    } else {
        return 'other'
    }
}
