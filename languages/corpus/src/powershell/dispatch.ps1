function Get-Kind {
    param(
        [string]$Path
    )
    switch -Regex ($Path) {
        '\.ps1$' { 'script' }
        '\.psd1$' { 'manifest' }
        '\.psm1$' { 'module' }
        default { 'other' }
    }
}
