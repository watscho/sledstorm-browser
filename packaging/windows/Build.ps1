# Windows PowerShell 5.1 on a disposable, approved x64 worker.
param([switch]$Hosted)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ([Environment]::OSVersion.Platform -ne 'Win32NT' -or
    $env:PROCESSOR_ARCHITECTURE -ne 'AMD64' -or !$env:RUNNER_TEMP) {
    throw 'Use an approved Windows x64 runner.'
}
$root = Split-Path (Split-Path $PSScriptRoot)
if ($Hosted) {
    . "$PSScriptRoot\Hosted.ps1"
    Assert-TestPush
    . "$PSScriptRoot\Check-Launcher.ps1"
    $inputs = Join-Path $root 'inputs'
    $output = Join-Path $env:RUNNER_TEMP 'w1-results'
    New-Item -ItemType Directory -Path $output | Out-Null
} else {
    if (!$env:SLED_WINDOWS_INPUTS -or !$env:SLED_WINDOWS_OUTPUT -or
        $env:SLED_WINDOWS_POLICY_SHA256 -notmatch '^[a-f0-9]{64}$') {
        throw 'Use an approved Windows x64 runner with a protected input policy.'
    }
    $inputs = (Get-Item -LiteralPath $env:SLED_WINDOWS_INPUTS).FullName
    $output = (Get-Item -LiteralPath $env:SLED_WINDOWS_OUTPUT).FullName
}
$work = Join-Path $env:RUNNER_TEMP ("sled-" + [Guid]::NewGuid().ToString('N'))
$payload = Join-Path $work 'payload'
$candidate = Join-Path $work 'candidate'
$version = (Get-Content -LiteralPath "$root\VERSION" -Raw).Trim()
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid version' }
$name = "SledStorm-$version-win-x64"
$installed = Join-Path $env:LOCALAPPDATA 'Programs\Sled Storm'
$profiles = Join-Path $env:LOCALAPPDATA 'Sled Storm\Profiles'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Sled Storm.lnk'
foreach ($path in @($installed, $profiles, $shortcut, 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\SledStormLauncher_is1')) {
    if (Test-Path -LiteralPath $path) { throw 'Use a fresh disposable user profile.' }
}

function Confirm-Hash($File, $Expected) {
    if ($Expected -notmatch '^[0-9a-f]{64}$' -or (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash -ne $Expected) {
        throw "Unapproved SHA-256 for $File"
    }
}

function Confirm-Tool($File, $Record, $Source) {
    if ($Record.source -cne $Source) { throw "Unapproved source for $File" }
    Confirm-Hash $File $Record.sha256
    $signature = Get-AuthenticodeSignature -LiteralPath $File
    if ($signature.Status -ne 'Valid' -or !$signature.SignerCertificate) { throw "Invalid signature on $File" }
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $digest = [BitConverter]::ToString($sha.ComputeHash($signature.SignerCertificate.RawData)).Replace('-', '')
        if ($digest -ne $Record.signerSha256) { throw "Unapproved publisher for $File" }
    } finally { $sha.Dispose() }
}

function Invoke-CheckedProgram($File, $Arguments) {
    $child = Start-Process -FilePath $File -ArgumentList $Arguments -PassThru
    if (!$child.WaitForExit(120000)) { throw "Timeout for $File" }
    if ($child.ExitCode -ne 0) { throw "Failed $File with exit code $($child.ExitCode)" }
}

$node = "$inputs\node.exe"
$nodeSource = 'https://nodejs.org/dist/v26.13.1/win-x64/node.exe'
$compiler = "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$tar = "$env:SystemRoot\System32\tar.exe"
$inno = "$inputs\Inno Setup 6"
$iscc = "$inno\ISCC.exe"
$edge = [Environment]::GetFolderPath('ProgramFilesX86') + '\Microsoft\Edge\Application\msedge.exe'
if (!(Test-Path -LiteralPath $edge)) { $edge = "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe" }
$nodeHash = 'f5109dc868ec38703ad8f305e0aceece717cb60d4889873f434017af4e96cccb'
if ($Hosted) {
    Install-HostedInputs
    $wsSource = 'https://registry.npmjs.org/ws/-/ws-8.23.2.tgz'
    $packageTest = 'server/test/private-windows.test.mjs'
    $stageOptions = @('--locked-prebuilt')
} else {
    $approval = "$inputs\approval.json"
    Confirm-Hash $approval $env:SLED_WINDOWS_POLICY_SHA256
    $policy = Get-Content -LiteralPath $approval -Raw | ConvertFrom-Json
    Confirm-Tool $node $policy.node $nodeSource
    Confirm-Hash $node $nodeHash
    Confirm-Tool $compiler $policy.compiler 'Microsoft Windows .NET Framework 4.8'
    Confirm-Tool $tar $policy.tar 'Microsoft Windows System32'
    Confirm-Tool $edge $policy.edge 'https://www.microsoft.com/edge'
    Confirm-Tool $iscc $policy.iscc 'https://jrsoftware.org/isdl.php'
    # Include the compiler DLL, templates and loader in the approved toolchain.
    $members = @($policy.innoFiles.PSObject.Properties)
    $actual = @(Get-ChildItem -LiteralPath $inno -Recurse -File -Force)
    if ($actual.Count -ne $members.Count) { throw 'Unexpected Inno Setup installation' }
    foreach ($file in $actual) {
        $key = $file.FullName.Substring($inno.Length + 1).Replace('\', '/')
        Confirm-Hash $file.FullName $policy.innoFiles.$key
    }
    $wsSource = $policy.wsSource
    $packageTest = 'server/test/windows-package.test.mjs'
    $stageOptions = @()
}

function Confirm-Version($File) {
    $metadata = [Diagnostics.FileVersionInfo]::GetVersionInfo($File)
    $actualVersion = "$($metadata.FileMajorPart).$($metadata.FileMinorPart).$($metadata.FileBuildPart)"
    if ($actualVersion -cne $version -or $metadata.FilePrivatePart -ne 0) { throw "Version mismatch for $File" }
}

function Test-Layout($Directory, [bool]$IsPortable, $Layout) {
    # Compare every file before executing anything from the distribution.
    $expected = @{}
    foreach ($item in Get-ChildItem -LiteralPath $payload -File -Recurse -Force) {
        $relative = $item.FullName.Substring($payload.Length + 1)
        if (!$IsPortable -and $relative -eq 'portable.flag') { continue }
        $expected[$relative] = (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash
    }
    foreach ($item in Get-ChildItem -LiteralPath $Directory -File -Recurse -Force) {
        $relative = $item.FullName.Substring($Directory.Length + 1)
        if (!$IsPortable -and $relative -match '^unins000\.(exe|dat)$') { continue }
        if (!$expected.ContainsKey($relative)) { throw "Unexpected file $relative" }
        Confirm-Hash $item.FullName $expected[$relative]
        $expected.Remove($relative)
    }
    if ($expected.Count) { throw "Missing files in $Directory" }
    Confirm-Version "$Directory\SledStorm.exe"
    if ($Hosted) {
        Confirm-Hash "$Directory\node.exe" $nodeHash
        Confirm-HostedTool "$Directory\node.exe" 'OpenJS Foundation'
    } else {
        Confirm-Tool "$Directory\node.exe" $policy.node $nodeSource
    }
    Invoke-CheckedProgram "$Directory\SledStorm.exe" '--smoke'
    $data = if ($IsPortable) { "$Directory\Data" } else { $profiles }
    if (!(Test-Path -LiteralPath "$data\data" -PathType Container)) { throw 'Wrong data location' }
    if ($Hosted) {
        if ($Layout -ne 'reinstall') {
            foreach ($number in 1..4) {
                $player = Join-Path $data "Player-$number"
                New-Item -ItemType Directory -Path $player | Out-Null
                Set-Content -LiteralPath "$player\ci-profile.txt" -Value "$Layout-$number" -Encoding ASCII
            }
        }
        Measure-Launcher $Directory $Layout $work
    }
    & $node "$PSScriptRoot\smoke.mjs" $Directory $edge $work
    if ($LASTEXITCODE) { throw 'Edge integration failed' }
    if ($Hosted) {
        & "$Directory\node.exe" "$PSScriptRoot\profiles.mjs" $Directory $edge $work $Layout
        if ($LASTEXITCODE) { throw "Four-profile integration failed for $Layout" }
    }
}

$env:NODE_OPTIONS = $null
$env:NODE_PATH = $null
New-Item -ItemType Directory -Path $work | Out-Null
Push-Location $root
try {
    & $node -e "if(process.arch !== 'x64' || process.version !== 'v26.13.1') process.exit(1)"
    if ($LASTEXITCODE) { throw 'Unexpected Node runtime' }
    & $node --test $packageTest web/launch-mode.test.mjs web/retroarch-pacing.test.mjs web/retroarch-netplay.test.mjs web/room-restore.test.mjs
    if ($LASTEXITCODE) { throw 'Source tests failed' }
    $archive = "$inputs\ws.tgz"
    & $node "$PSScriptRoot\verify-ws.mjs" $archive $wsSource
    if ($LASTEXITCODE) { throw 'Unapproved ws archive' }
    & $tar -xf $archive -C $work
    if ($LASTEXITCODE) { throw 'Cannot extract locked ws package' }
    & $node "$PSScriptRoot\payload.mjs" $inputs $work @stageOptions
    if ($LASTEXITCODE) { throw 'Staging failed' }

    # Put tests in a separate copy. Neither package contains fixtures.
    $tests = "$work\tests"
    Copy-Item -LiteralPath $payload -Destination $tests -Recurse
    New-Item -ItemType Directory -Path "$tests\server\test" | Out-Null
    Copy-Item server/test/fixtures.ts,server/test/windows-launcher.test.ts "$tests\server\test"
    Copy-Item research/network/retroarch-relay.test.mjs "$tests\research\network"
    & $node --test "$tests\server\test\windows-launcher.test.ts" "$tests\research\network\retroarch-relay.test.mjs"
    if ($LASTEXITCODE) { throw 'Host and relay tests failed' }

    if ($Hosted -and $env:SLED_DESKTOP_RELEASE -eq '1') {
        Copy-Item server/test/live-tunnel.mjs "$tests\server\test"
        & $node "$tests\server\test\live-tunnel.mjs" "$payload"
        if ($LASTEXITCODE) { throw 'Windows live tunnel check failed' }
    }

    $refs = '/reference:System.dll,System.Core.dll,System.Drawing.dll,System.Windows.Forms.dll,System.Web.Extensions.dll'
    $flags = @('/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001',$refs,"/win32icon:$work\SledStorm.ico")
    @(
        ('[assembly: System.Reflection.AssemblyVersion("' + $version + '.0")]')
        ('[assembly: System.Reflection.AssemblyFileVersion("' + $version + '.0")]')
    ) | Set-Content -LiteralPath "$work\Version.cs" -Encoding ASCII
    & $compiler @flags "/out:$payload\SledStorm.exe" "$PSScriptRoot\Launcher.cs" "$PSScriptRoot\Host.cs" "$work\Version.cs"
    if ($LASTEXITCODE) { throw 'Launcher compilation failed' }
    New-Item -ItemType Directory -Path $candidate | Out-Null
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = "$candidate\$name-portable.zip"
    [IO.Compression.ZipFile]::CreateFromDirectory($payload, $zip)
    & $iscc "/DAppRelease=$version" "/DPayload=$payload" "/DAppIcon=$work\SledStorm.ico" "/DCandidate=$candidate" "$PSScriptRoot\Setup.iss"
    if ($LASTEXITCODE) { throw 'Setup compilation failed' }

    $portable = "$work\Portable test"
    if ($Hosted) { $portable += ' ' + [char]0x0416 }
    [IO.Compression.ZipFile]::ExtractToDirectory($zip, $portable)
    Test-Layout $portable $true 'portable'
    if (Test-Path -LiteralPath $profiles) { throw 'Portable wrote to installed data' }
    $setup = "$candidate\$name-setup.exe"
    $silent = '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART'
    Invoke-CheckedProgram $setup $silent
    Test-Layout $installed $false 'setup'
    if (!(Test-Path -LiteralPath $shortcut)) { throw 'Start menu shortcut missing' }
    $sentinel = "$profiles\keep.txt"
    Set-Content -LiteralPath $sentinel -Value 'preserve'
    Invoke-CheckedProgram $setup $silent
    Test-Layout $installed $false 'reinstall'
    if ($Hosted) { Confirm-Profiles "$portable\Data" $profiles }
    Invoke-CheckedProgram "$installed\unins000.exe" $silent
    if ($Hosted) { Confirm-Profiles "$portable\Data" $profiles }
    if ((Test-Path -LiteralPath "$installed\SledStorm.exe") -or (Test-Path -LiteralPath $shortcut) -or
        (Get-Content -LiteralPath $sentinel) -ne 'preserve') { throw 'Uninstall check failed' }
    if ($Hosted) {
        Confirm-Version $setup
        & $node "$PSScriptRoot\ci-report.mjs" $work $output $version
        if ($LASTEXITCODE) { throw 'Incomplete or invalid Windows report' }
    }
    @($zip, $setup) | ForEach-Object {
        (Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash.ToLowerInvariant() + '  ' + [IO.Path]::GetFileName($_)
    } | Set-Content -LiteralPath "$candidate\SHA256SUMS" -Encoding ASCII
    if ($Hosted) {
        $sums = (Get-FileHash -LiteralPath "$candidate\SHA256SUMS" -Algorithm SHA256).Hash.ToLowerInvariant()
        Add-Content -LiteralPath $env:GITHUB_OUTPUT -Value "sums=$sums" -Encoding ASCII
    }
    $result = Join-Path $output "$name-$env:GITHUB_RUN_ID-$env:GITHUB_RUN_ATTEMPT"
    if (Test-Path -LiteralPath $result) { throw 'Output already exists' }
    Move-Item -LiteralPath $candidate -Destination $result
    Write-Host "Verified candidates remain on the runner at $result"
} finally {
    Pop-Location
    Remove-Item -LiteralPath $work -Recurse -Force
}
