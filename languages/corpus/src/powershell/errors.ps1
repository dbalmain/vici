function Read-Config {
    param(
        [string]$Path
    )
    try {
        $text = [System.IO.File]::ReadAllText($Path)
        return $text
    } catch [System.Management.Automation.ItemNotFoundException] {
        Write-Error $_
        return $null
    } finally {
        Write-Verbose "read $Path"
    }
}
