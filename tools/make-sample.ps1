param(
    [Parameter(Mandatory=$true)][string]$ClientExe,
    [string]$Destination
)
$ErrorActionPreference = 'Stop'
if (!$Destination) { $Destination = Join-Path $PSScriptRoot '../public/samples/relay.turtheme' }
$assembly = [Reflection.Assembly]::LoadFrom((Resolve-Path -LiteralPath $ClientExe).Path)
if ($assembly.GetName().Name -ne 'UsbMonitorL') { throw 'Expected the TURZX Windows application' }
Add-Type -AssemblyName System.Drawing
Add-Type -Path (Join-Path $PSScriptRoot 'RelaySample.cs') -ReferencedAssemblies System.Drawing,System,System.Core
$parent = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($Destination))
[IO.Directory]::CreateDirectory($parent) | Out-Null
[RelaySample]::Write($assembly, [IO.Path]::GetFullPath($Destination))
