# Widget module manifest.
@{
    RootModule = 'Widgets.psm1'
    ModuleVersion = '1.4.0'
    GUID = 'b7e1c2a4-6f08-4d3e-9a55-1c0e8d2f4a61'
    Author = 'Workshop'
    Description = 'Widget inventory helpers.'
    PowerShellVersion = '5.1'
    FunctionsToExport = @('Get-Widget', 'New-Widget')
    CmdletsToExport = @()
    VariablesToExport = @()
    AliasesToExport = @()
    PrivateData = @{
        Tags = @('widget', 'inventory')
    }
}
