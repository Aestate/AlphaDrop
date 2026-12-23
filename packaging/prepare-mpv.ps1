[CmdletBinding()]
param([ValidateSet('debug','release')][string]$Profile='release')
$ErrorActionPreference='Stop'
$project=Split-Path $PSScriptRoot
$dest=Join-Path $project "src-tauri/target/$Profile"
$cache=Join-Path $project '.build/mpv'
New-Item -ItemType Directory -Path $cache,$dest -Force | Out-Null
$archive=Join-Path $cache 'lgpl.zip'
$url='https://github.com/mpv-player/mpv/releases/download/v0.42.0/libmpv-v0.42.0-x86_64-w64-mingw32-lgpl.zip'
$sha='8e5f77430efc53ef175804ba6618527e3af0448a0dcabf04d3cc72659d1a6fce'
if (!(Test-Path -LiteralPath $archive)) {
  Invoke-WebRequest -Uri $url -OutFile $archive
}
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $sha) {throw 'Unexpected libmpv archive checksum'}
$zip=[IO.Compression.ZipFile]::OpenRead($archive)
try {
  foreach ($name in @('libmpv-2.dll','mpv-LICENSE.txt')) {
    $entry=if ($name -eq 'mpv-LICENSE.txt') {$zip.GetEntry('LICENSE.LGPL')} else {$zip.GetEntry($name)}
    if (!$entry) {throw "Missing libmpv payload: $name"}
    $target=Join-Path $dest $name
    [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$target,$true)
    Write-Output $target
  }
} finally {
  $zip.Dispose()
}
foreach ($name in @('mpv-NOTICE.txt','LGPL-3.0.txt','GPL-3.0.txt')) {
  $target=Join-Path $dest $name
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $target -Force
  Write-Output $target
}
