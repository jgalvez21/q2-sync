# Installs dist's .msi, through its windows, where the old Setup .exe is installed, and where only bits of it are left.
# Every file has to be this version's, the settings have to stay, and nothing may be left that could take the files later.
param([string]$Shots)
$ErrorActionPreference = 'Stop'
$msi = (Get-Item dist/Q2-Sync-*-Windows.msi).FullName
$dir = "$env:LOCALAPPDATA\Programs\q2-sync"
# Windows lists the .msi in one or the other, by the account
$list = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
$settings = "$env:APPDATA\q2-sync\kept-by-the-test.json"
function Entries() { @(Get-ChildItem $list -ErrorAction SilentlyContinue | Where-Object { $_.GetValue('DisplayName') -like 'Q2 Sync*' }) }
function Setup() {
  $p = Start-Process (Get-Item old/*.exe).FullName -ArgumentList '/S' -PassThru
  if (!$p.WaitForExit(90000)) { throw 'the old Setup is still running' }
  $end = (Get-Date).AddSeconds(30)
  while ($q = Get-Process 'Q2 Sync' -ErrorAction SilentlyContinue) { if ((Get-Date) -gt $end) { throw 'the old one is still running' }; $q | Stop-Process -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 500 }
  $script:old = Entries | Where-Object { $_.GetValue('UninstallString') -like '*Uninstall Q2 Sync.exe*' }
  if (!$old) { throw 'the old Setup left no entry: this proves nothing' }
  "Old: $($old.Name) $($old.GetValue('DisplayVersion'))"
}
function Over($what) {
  "---- $what"
  New-Item -ItemType Directory -Force (Split-Path $settings) | Out-Null; 'kept' | Set-Content $settings
  test/msi-ui.ps1 -Msi $msi -Shots $Shots -Do install
  $e = @(Entries)
  if ($e.Count -ne 1 -or $e[0].Name -eq $old.Name) { throw "entries: $($e.Name -join ', ')" }
  if (Test-Path "$dir\Uninstall Q2 Sync.exe") { throw 'the old uninstaller is still there' }
  if (!(Test-Path $settings)) { throw 'the settings are gone' }
  $from = (Get-Item dist/win-unpacked).FullName; $n = 0
  foreach ($f in Get-ChildItem $from -Recurse -File) {
    $there = $dir + $f.FullName.Substring($from.Length); $n++
    if (!(Test-Path -LiteralPath $there)) { throw "missing: $there" }
    if ((Get-FileHash -LiteralPath $there).Hash -ne (Get-FileHash -LiteralPath $f.FullName).Hash) { throw "not this version's: $there" }
  }
  "$n files are this version's"
  test/msi-ui.ps1 -Msi $msi -Shots $Shots -Do remove
  if ((Test-Path "$dir\Q2 Sync.exe") -or @(Entries).Count) { throw 'left after removing' }
}
gh release download v1.7.0 -p '*etup*.exe' -D old
Setup; Over 'over the old Setup'
Setup; Remove-Item -Recurse -Force $dir; Over 'over its entry alone, without the program'
Setup; Remove-Item -Recurse $old.PSPath; Over 'over its files alone, without the entry'
Remove-Item $settings
'All good'
