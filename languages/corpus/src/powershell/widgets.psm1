$script:catalog = @{}

function Get-Widget {
    param(
        [string]$Name
    )
    if ($script:catalog.ContainsKey($Name)) {
        return $script:catalog[$Name]
    }
    return $null
}

function New-Widget {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Name
    )
    $script:catalog[$Name] = $Name
    Write-Output $Name
}
