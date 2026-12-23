[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
$project=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$work=Join-Path $project ('.build/packaging-tests/'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work -Force | Out-Null
$clang=Join-Path $project '.build/llvm-mingw-20261202-ucrt-x86_64/bin/x86_64-w64-mingw32-clang.exe'
$fixture=Join-Path $work 'alphadrop.exe'
& $clang '-municode' '-O2' '-static' (Join-Path $PSScriptRoot 'test-fixture.c') '-o' $fixture
if ($LASTEXITCODE -ne 0) {throw 'Fixture compilation failed'}
& (Join-Path $PSScriptRoot 'build-distribution.ps1') -Application $fixture -OutputDirectory $work -TestFixture | Out-Host
$portable=Join-Path $work 'fixture-AlphaDrop-1.12.10-Windows-x64-Portable.exe'
$log=Join-Path $work 'child.txt'
$cardOne=Join-Path $work 'card one';$cardTwo=Join-Path $work 'card two'
New-Item -ItemType Directory -Path $cardOne,$cardTwo -Force | Out-Null
$oldLog=$env:ALPHADROP_PACKAGING_TEST_LOG
try {
  $env:ALPHADROP_PACKAGING_TEST_LOG=$log
  $process=Start-Process -FilePath $portable -ArgumentList '--local-only',('"'+$cardOne+'"'),('"'+$cardTwo+'"') -WindowStyle Hidden -PassThru
  $deadline=[DateTime]::UtcNow.AddSeconds(15)
  while (!(Test-Path -LiteralPath $log) -and [DateTime]::UtcNow -lt $deadline -and !$process.HasExited) {Start-Sleep -Milliseconds 50}
  if (!(Test-Path -LiteralPath $log)) {throw 'Fixture did not launch'}
  $lines=[IO.File]::ReadAllLines($log)
  $extracted=$lines[0]
  if (!$lines[1].Contains('--local-only') -or !$lines[1].Contains('"'+$cardOne+'"') -or !$lines[1].Contains('"'+$cardTwo+'"')) {throw 'Launcher lost arguments'}
  if (!(Test-Path -LiteralPath $extracted)) {throw 'Payload was removed while the child was running'}
  $acl=Get-Acl -LiteralPath (Split-Path (Split-Path $extracted))
  if (!$acl.AreAccessRulesProtected) {throw 'Temporary payload directory DACL is not protected'}
  if (!$process.WaitForExit(15000)) {throw 'Launcher did not exit after child completion'}
  if ($process.ExitCode -ne 37) {throw "Child exit code not propagated: $($process.ExitCode)"}
  if (Test-Path -LiteralPath $extracted) {throw 'Temporary extracted executable remained after exit'}
  [ordered]@{passed=$true;child_exit=37;arguments_preserved=$true;protected_dacl=$true;removed_after_exit=$true;installer_executed=$false;real_app_executed=$false;devices_accessed=$false;work=$work} | ConvertTo-Json | Tee-Object -FilePath (Join-Path $work 'result.json')
} finally {$env:ALPHADROP_PACKAGING_TEST_LOG=$oldLog}
