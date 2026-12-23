[CmdletBinding()]
param(
  [string]$Application,
  [string]$WebView2Loader,
  [string[]]$AdditionalRuntimeDll=@(),
  [string]$OutputDirectory,
  [string]$Version='1.12.10',
  [switch]$TestFixture
)
$ErrorActionPreference='Stop'
$project=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (!$Application) {$Application=Join-Path $project 'src-tauri/target/release/alphadrop.exe'}
$Application=(Resolve-Path -LiteralPath $Application).Path
if (!$OutputDirectory) {$OutputDirectory=Join-Path $project 'release'}
$OutputDirectory=[IO.Path]::GetFullPath($OutputDirectory)
if (!$OutputDirectory.StartsWith($project+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) {throw 'Build outputs must remain inside the AlphaDrop project.'}
if ($Version -notmatch '^\d+\.\d+\.\d+$') {throw 'Version must be x.y.z'}
$compiler=& (Join-Path $PSScriptRoot 'prepare-nsis.ps1')
$compiler=@($compiler)[-1]
$work=Join-Path $project ('.build/packaging/'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work,$OutputDirectory -Force | Out-Null
$files=[ordered]@{'alphadrop.exe'=$Application}
if (!$TestFixture) {
  foreach ($tool in (& (Join-Path $PSScriptRoot 'prepare-mpv.ps1'))) {
    $files[[IO.Path]::GetFileName($tool)]=$tool
  }
  if (!$WebView2Loader) {$WebView2Loader=Join-Path (Split-Path $Application) 'WebView2Loader.dll'}
  $files['WebView2Loader.dll']=(Resolve-Path -LiteralPath $WebView2Loader).Path
}
foreach ($dll in $AdditionalRuntimeDll) {
  $path=(Resolve-Path -LiteralPath $dll).Path
  $name=[IO.Path]::GetFileName($path)
  if ($name -notmatch '^[a-zA-Z0-9._-]+\.dll$' -or $files.Contains($name)) {throw "Invalid/duplicate runtime DLL: $name"}
  $files[$name]=$path
}
function Escape-Nsis([string]$value) {return $value.Replace('$','$$').Replace('"','$\"')}
$payload=@();$remove=@();$manifest=@()
foreach ($entry in $files.GetEnumerator()) {
  $payload+='File /oname='+$entry.Key+' "'+(Escape-Nsis $entry.Value)+'"'
  $remove+='Delete "$INSTDIR\'+$entry.Key+'"'
  $manifest+=[ordered]@{name=$entry.Key;bytes=(Get-Item -LiteralPath $entry.Value).Length;sha256=(Get-FileHash -LiteralPath $entry.Value -Algorithm SHA256).Hash.ToLowerInvariant()}
}
$payloadPath=Join-Path $work 'payload.nsh';$removePath=Join-Path $work 'remove.nsh'
$utf8=[Text.UTF8Encoding]::new($false)
[IO.File]::WriteAllLines($payloadPath,$payload,$utf8);[IO.File]::WriteAllLines($removePath,$remove,$utf8)
$prefix=if($TestFixture){'fixture-'}else{''}
$outputs=@()
foreach ($type in @('installer','portable')) {
  $suffix=if($type -eq 'installer'){'Setup'}else{'Portable'}
  $output=Join-Path $OutputDirectory ($prefix+'AlphaDrop-'+$Version+'-Windows-x64-'+$suffix+'.exe')
  $args=@('/V3','/WX','/INPUTCHARSET','UTF8',('/DVERSION='+$Version),('/DOUTPUT='+$output),('/DPAYLOAD_INCLUDE='+$payloadPath),('/DREMOVE_INCLUDE='+$removePath))
  if ($TestFixture) {$args+='/DTEST_FIXTURE'}
  $args+=Join-Path $PSScriptRoot ($type+'.nsi')
  & $compiler @args 2>&1 | Tee-Object -FilePath (Join-Path $work ($type+'.log')) | Out-Host
  if ($LASTEXITCODE -ne 0) {throw "$type packaging failed ($LASTEXITCODE); see $work"}
  $outputs+=[ordered]@{file=[IO.Path]::GetFileName($output);bytes=(Get-Item -LiteralPath $output).Length;sha256=(Get-FileHash -LiteralPath $output -Algorithm SHA256).Hash.ToLowerInvariant()}
}
$document=[ordered]@{version=$Version;unsigned=$true;fixture=[bool]$TestFixture;built_utc=[DateTime]::UtcNow.ToString('o');nsis='3.11';payload=$manifest;artifacts=$outputs;runtime='Microsoft Edge WebView2 Evergreen; detected, never silently downloaded'}
$manifestPath=Join-Path $OutputDirectory ($prefix+'AlphaDrop-'+$Version+'-manifest.json')
[IO.File]::WriteAllText($manifestPath,($document|ConvertTo-Json -Depth 8),$utf8)
foreach ($artifact in $outputs) {Write-Output (Join-Path $OutputDirectory $artifact.file)}
Write-Output $manifestPath
