# Opens the .msi as a double click does and goes through its windows by their buttons: each must show and say what's meant.
#   powershell -File test/msi-ui.ps1 -Msi FILE -Shots DIR -Do install|remove|refused|look [-Print]
# look: only says which windows show. -Print also puts the pictures in the log, as base64.
param([string]$Msi, [string]$Shots, [string]$Do, [switch]$Print)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
New-Item -ItemType Directory -Force $Shots | Out-Null
Add-Type -Namespace Q2 -Name Win -MemberDefinition '[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);'
$ui = [System.Windows.Automation.AutomationElement]
$all = [System.Windows.Automation.Condition]::TrueCondition
$n = 0

function Shot($name) {
  $script:n++
  $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $img = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  try {
    [System.Drawing.Graphics]::FromImage($img).CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
    $file = Join-Path $Shots "msi-$Do-$n-$name.jpg"
    $img.Save($file, [System.Drawing.Imaging.ImageFormat]::Jpeg)
    if ($Print) { "PICTURE $Do-$n-$name $([Convert]::ToBase64String([IO.File]::ReadAllBytes($file)))" }
  } catch { "no picture: $_" }
}
# The installer's windows: those of any msiexec
function Windows() {
  $ids = @(Get-Process msiexec -ErrorAction SilentlyContinue | ForEach-Object Id)
  @($ui::RootElement.FindAll('Children', $all) | Where-Object { $ids -contains $_.Current.ProcessId -and !$_.Current.IsOffscreen })
}
function Texts($w) { @($w.FindAll('Descendants', $all) | ForEach-Object { $_.Current.Name } | Where-Object { $_ }) -join ' | ' }
function Button($name) {
  foreach ($w in Windows) {
    $b = $w.FindAll('Descendants', $all) | Where-Object { $_.Current.NativeWindowHandle -and ($_.Current.Name -replace '&', '').Trim() -eq $name -and $_.Current.ClassName -eq 'Button' -and $_.Current.IsEnabled } | Select-Object -First 1
    if ($b) { return $b }
  }
}
function Press($name, $seconds = 30) {
  $end = (Get-Date).AddSeconds($seconds)
  while (!($b = Button $name)) {
    if ((Get-Date) -gt $end) { Shot 'stuck'; foreach ($w in Windows) { "window: $($w.Current.Name): $(Texts $w)" }; foreach ($w in Windows) { $w.FindAll('Descendants', $all) | ForEach-Object { "  $($_.Current.ClassName) '$($_.Current.Name)' $($_.Current.IsEnabled) $($_.Current.NativeWindowHandle) $($_.Current.ControlType.ProgrammaticName)" } }; throw "no button $name after $seconds s" }
    Start-Sleep -Milliseconds 200
  }
  "$(Get-Date -Format HH:mm:ss) $name <- $(foreach ($w in Windows) { Texts $w })"
  Shot $name
  [void][Q2.Win]::PostMessage([IntPtr]$b.Current.NativeWindowHandle, 0xF5, [IntPtr]::Zero, [IntPtr]::Zero)      # BM_CLICK
  Start-Sleep -Milliseconds 400
}
function Says($text) {
  $end = (Get-Date).AddSeconds(30)
  while (!((@(foreach ($w in Windows) { Texts $w }) -join ' ').Contains($text))) { if ((Get-Date) -gt $end) { Shot 'silent'; throw "it doesn't say: $text" }; Start-Sleep -Milliseconds 200 }
}
function Ended() {
  $end = (Get-Date).AddSeconds(30)
  while (Windows) { if ((Get-Date) -gt $end) { throw 'the installer is still open' }; Start-Sleep -Milliseconds 200 }
}

"Opening $Msi"
Start-Process (Resolve-Path $Msi).Path
switch ($Do) {
  'look' {
    $seen = @{}
    for ($i = 0; $i -lt 100; $i++) { foreach ($w in Windows) { $t = "$($w.Current.Name): $(Texts $w)"; if (!$seen[$t]) { $seen[$t] = 1; "$(Get-Date -Format HH:mm:ss) window: $t" } }; Start-Sleep -Milliseconds 300 }
    Shot 'end'
    "windows seen: $($seen.Count)"
    Get-Process msiexec, 'Q2 Sync' -ErrorAction SilentlyContinue | ForEach-Object { "running: $($_.ProcessName) $($_.MainWindowTitle)" }
  }
  'install' {
    Press 'Next'; Press 'Install'; Shot 'progress'; if ($env:APP -eq 'open') { Says 'Files in Use'; Press 'OK'; Says 'unable to automatically close'; Shot 'unable'; Get-Process 'Q2 Sync' | ForEach-Object { [void]$_.CloseMainWindow() }; Start-Sleep 3; "left: $(@(Get-Process 'Q2 Sync' -ErrorAction SilentlyContinue).Count)"; Press 'OK' }; Press 'Finish' 90; Ended
    $end = (Get-Date).AddSeconds(30)
    while (!($p = Get-Process 'Q2 Sync' -ErrorAction SilentlyContinue | Where-Object MainWindowHandle)) { if ((Get-Date) -gt $end) { throw 'the app did not open' }; Start-Sleep -Milliseconds 300 }
    "The app: $($p.Path)"
    Start-Sleep 2; Shot 'app'
    Get-Process 'Q2 Sync' | Stop-Process -Force
  }
  'remove' { Says 'is already installed'; Press 'Next'; Press 'Remove'; Press 'Remove'; Press 'Finish' 90; Ended }
  'refused' { Says 'Remove it first'; Press 'OK' }
}
'Done'
