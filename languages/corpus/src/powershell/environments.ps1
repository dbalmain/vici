param([string]$Environment = 'staging')

$replicas = switch ($Environment) {
    prod { 6 }
    staging { 2 }
    'dev' { 1 }
    default { throw "unknown environment: $Environment" }
}

switch -Wildcard ($env:COMPUTERNAME) {
    'BUILD-*' { Write-Output 'build agent' }
    default { Write-Output 'workstation' }
}

Write-Output "replicas: $replicas"
