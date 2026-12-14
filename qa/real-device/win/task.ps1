# Start or remove the interactive scheduled task that hosts win/agent.py in the console session.
# Placeholders are filled by lib/execs.py: __TASK__ __HARNESS__ __RUN__ __DO__
$ErrorActionPreference = 'Stop'
$n = '__TASK__'; $h = '__HARNESS__'; $r = '__RUN__'; $do = '__DO__'
if ($do -eq 'start') {
  $py = (Get-Command pythonw).Source
  New-Item -ItemType Directory -Force $r | Out-Null
  $a = New-ScheduledTaskAction -Execute $py -Argument "-X utf8 -B `"$h\win\agent.py`" --run `"$r`" --port 29546" -WorkingDirectory $h
  $p = New-ScheduledTaskPrincipal -UserId "$env:COMPUTERNAME\$env:USERNAME" -LogonType Interactive -RunLevel Limited
  $s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 6)
  Register-ScheduledTask -TaskName $n -Action $a -Principal $p -Settings $s -Force | Out-Null
  Start-ScheduledTask $n; Start-Sleep 3
  "task $n " + (Get-ScheduledTask $n).State
} else {
  $t = Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue
  if ($t) { Stop-ScheduledTask $n -ErrorAction SilentlyContinue; Unregister-ScheduledTask $n -Confirm:$false; "removed $n" } else { "no task $n" }
}
