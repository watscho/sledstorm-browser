# Called by the W1 branch or the shared owner release workflow.
function Assert-TestPush {
    if ($env:SLED_DESKTOP_RELEASE -ceq '1') {
        if ($env:GITHUB_REF -cne 'refs/heads/main' -or
            $env:GITHUB_WORKFLOW_REF -cne 'watscho/sledstorm-browser/.github/workflows/desktop-release.yml@refs/heads/main' -or
            $env:GITHUB_EVENT_NAME -cnotin @('push', 'workflow_dispatch')) { throw 'Unexpected desktop release ref' }
    } elseif ($env:GITHUB_EVENT_NAME -cne 'push' -or $env:GITHUB_REF -cne 'refs/heads/w1-windows-tests') {
        throw 'Unexpected test branch'
    }
    if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
        $env:GITHUB_REPOSITORY -cne 'watscho/sledstorm-browser' -or $env:GITHUB_REPOSITORY_ID -ne '1448534235' -or
        $env:GITHUB_RUN_ATTEMPT -ne '1' -or $env:GITHUB_ACTOR -cne 'watscho' -or $env:GITHUB_TRIGGERING_ACTOR -cne 'watscho') {
        throw 'Requires an approved owner build on a standard runner.'
    }
    $event = Get-Content -LiteralPath $env:GITHUB_EVENT_PATH -Raw | ConvertFrom-Json
    if ($event.repository.private -ne $false -or $event.repository.fork -ne $false -or
        $event.repository.full_name -cne $env:GITHUB_REPOSITORY -or
        ($env:GITHUB_EVENT_NAME -ceq 'push' -and ($event.deleted -ne $false -or $event.after -cne $env:GITHUB_SHA))) {
        throw 'Unexpected test push.'
    }
}

function Confirm-HostedTool($File, $Publisher) {
    $signature = Get-AuthenticodeSignature -LiteralPath $File
    if ($signature.Status -ne 'Valid' -or !$signature.SignerCertificate) { throw "Invalid signature on $File" }
    $subject = $signature.SignerCertificate.Subject
    if ($subject -notmatch "(^|,\s*)(O|CN)=($Publisher)(,|$)") { throw "Unexpected publisher for $File" }
    Write-Host "$([IO.Path]::GetFileName($File)) SHA256 $((Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash)"
}

function Install-HostedInputs {
    # GitHub keeps Windows, the .NET Framework and Edge up to date. Require
    # their system paths, a valid Microsoft signature and record exact hashes.
    foreach ($tool in @($compiler, $tar, $edge)) { Confirm-HostedTool $tool 'Microsoft Corporation' }
    $ProgressPreference = 'SilentlyContinue'
    $installer = Join-Path $inputs 'innosetup-6.7.4.exe'
    $source = 'https://github.com/jrsoftware/issrc/releases/download/is-6_7_4/innosetup-6.7.4.exe'
    Invoke-WebRequest -UseBasicParsing -Uri $source -OutFile $installer
    Confirm-Hash $installer 'a549929319f9120716677c685535ca4671e4b937b5fdc87e2585f32d8eb30e8c'
    Confirm-HostedTool $installer 'Pyrsys B\.V\.'
    $flags = '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /SP- /NOICONS /DIR="' + $inno + '"'
    Invoke-CheckedProgram $installer $flags
    Confirm-HostedTool $iscc 'Pyrsys B\.V\.'
    Invoke-WebRequest -UseBasicParsing -Uri $nodeSource -OutFile $node
    Confirm-Hash $node $nodeHash
    Confirm-HostedTool $node 'OpenJS Foundation'
    # The locked SHA-512 is checked in Build.ps1 before extraction.
    Invoke-WebRequest -UseBasicParsing -Uri 'https://registry.npmjs.org/ws/-/ws-8.22.1.tgz' -OutFile "$inputs\ws.tgz"
}
