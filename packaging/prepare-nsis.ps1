[CmdletBinding()]
param([switch]$Download)
$ErrorActionPreference='Stop'
$project=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$archive=Join-Path $project '.build/nsis-3.11.zip'
$compiler=Join-Path $project '.build/nsis-3.11/Bin/makensis.exe'
$expected='c7d27f780ddb6cffb4730138cd1591e841f4b7edb155856901cdf5f214394fa1'
if (!(Test-Path -LiteralPath $archive)) {
  if (!$Download) {throw 'NSIS archive missing; use -Download to fetch the official portable archive.'}
  New-Item -ItemType Directory -Path (Split-Path $archive) -Force | Out-Null
  Invoke-WebRequest -Uri 'https://downloads.sourceforge.net/project/nsis/NSIS%203/3.11/nsis-3.11.zip?download=1' -OutFile $archive
}
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $expected) {throw 'Official NSIS archive SHA-256 mismatch. Nothing was extracted or executed.'}
if (!(Test-Path -LiteralPath $compiler)) {Expand-Archive -LiteralPath $archive -DestinationPath (Join-Path $project '.build') -Force}
$version=& $compiler /VERSION
if ($LASTEXITCODE -ne 0 -or $version -notmatch '3\.11') {throw 'Unexpected NSIS compiler version'}
Write-Output $compiler
