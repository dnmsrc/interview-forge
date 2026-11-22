# Kill ALL interview-forge electron + vite/dev.mjs node processes (ASCII only).
# Used when a stale electron holds the db file lock and the new instance hits disk I/O error.
$ErrorActionPreference = 'SilentlyContinue'
$procs = Get-CimInstance Win32_Process -Filter "Name='electron.exe' OR Name='node.exe'"
$targets = @()
foreach ($p in $procs) {
  $cmd = [string]$p.CommandLine
  # electron main process command line carries the app path; vite/dev.mjs are the node chain
  if ($cmd -match 'interview-forge' -and ($p.Name -eq 'electron.exe' -or $cmd -match 'dev\.mjs' -or $cmd -match 'electron-vite')) {
    $targets += $p
  }
}
foreach ($p in $targets) {
  Write-Output ("kill {0} {1}" -f $p.ProcessId, ([string]$p.Name))
  Stop-Process -Id $p.ProcessId -Force
}
Write-Output ("killed {0} procs" -f $targets.Count)
