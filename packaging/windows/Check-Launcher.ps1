# CI only. Observe the real window and its exact direct child. Do not count
# runner tools, unrelated Node processes, browser sessions or synthetic tests.
function Read-ProcessSample($Instance) {
    $Instance.Refresh()
    if ($Instance.HasExited) { throw 'Launcher process exited during sampling' }
    return @{
        pid = $Instance.Id
        cpuMs = $Instance.TotalProcessorTime.TotalMilliseconds
        bytes = $Instance.WorkingSet64
    }
}

function Measure-Launcher($Directory, $Layout, $ReportDir) {
    $app = Start-Process -FilePath "$Directory\SledStorm.exe" -WorkingDirectory $Directory -PassThru
    $server = $null
    try {
        $clock = [Diagnostics.Stopwatch]::StartNew()
        $title = if ($Layout -eq 'portable') { 'Sled Storm  /  Portable' } else { 'Sled Storm' }
        do {
            Start-Sleep -Milliseconds 250
            $app.Refresh()
            if ($app.HasExited -or $clock.Elapsed.TotalSeconds -gt 30) { throw "Window not ready for $Layout" }
        } until ($app.MainWindowHandle -ne [IntPtr]::Zero -and $app.MainWindowTitle -ceq $title)
        $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $($app.Id)" |
            Where-Object { $_.ExecutablePath -eq "$Directory\node.exe" })
        if ($children.Count -ne 1) { throw 'Expected one packaged server' }
        $server = Get-Process -Id $children[0].ProcessId -ErrorAction Stop
        $null = $server.Handle
        if ($server.Path -ne "$Directory\node.exe") { throw 'Server path changed' }
        Start-Sleep -Seconds 3
        $clock.Restart()
        $samples = @(for ($i = 0; $i -le 10; $i++) {
            if ($i) { Start-Sleep -Milliseconds 500 }
            $window = Read-ProcessSample $app
            if (!$app.Responding -or $app.MainWindowTitle -cne $title) { throw 'Unresponsive launcher' }
            @{ ms = $clock.Elapsed.TotalMilliseconds; launcher = $window; server = (Read-ProcessSample $server) }
        })
        if (!$app.CloseMainWindow() -or !$app.WaitForExit(20000) -or $app.ExitCode -ne 0) { throw 'Launcher did not close normally' }
        if (!$server.WaitForExit(10000) -or $server.ExitCode -ne 0) { throw 'Server did not exit normally' }
        ConvertTo-Json -InputObject $samples -Depth 5 | Set-Content -LiteralPath "$ReportDir\$Layout.json" -Encoding ASCII
    } finally {
        if (!$app.HasExited) {
            $null = $app.CloseMainWindow()
            if (!$app.WaitForExit(10000)) { $app.Kill() }
        }
        $app.Dispose()
        if ($server) { $server.Dispose() }
    }
}

function Confirm-Profiles($PortableData, $InstalledData) {
    foreach ($number in 1..4) {
        foreach ($folder in @($PortableData, $InstalledData)) {
            $type = if ($folder -eq $PortableData) { 'portable' } else { 'setup' }
            if ((Get-Content -LiteralPath "$folder\Player-$number\ci-profile.txt") -cne "$type-$number") {
                throw 'Missing or mixed profile after launch, reinstall or uninstall'
            }
        }
    }
}
