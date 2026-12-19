param([string]$Env = 'dev')

switch ($Env) {
    dev { Write-Output 'development' }
    debug { Write-Output 'debugging' }
    prod { Write-Output 'production' }
    Default { Write-Output 'unknown' }
}

switch -Wildcard ($Env) {
    'd*' { 'starts with d' }
    default { 'other' }
}
