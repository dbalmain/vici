#Requires -Version 5.1

function Build-Widget {
    <#
    .SYNOPSIS
        Copy one widget tree into the output directory.
    .PARAMETER Name
        Widget directory name.
    .PARAMETER Count
        How many copies to stage.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [string]$Name,

        [int]$Count = 1
    )

    $source = Join-Path $PSScriptRoot $Name
    $dest = Join-Path $PSScriptRoot 'out'
    $params = @{
        Path = $source
        Destination = $dest
        Force = $true
    }
    Copy-Item @params
    Write-Verbose "staged $Name ($Count)"

    $pack = Join-Path $PSScriptRoot 'pack.ps1'
    & $pack -Name $Name
    . ./helpers.ps1
    Get-Item $dest
}

Build-Widget -Name 'clock' -Count 2
Select-String 'error' $log
