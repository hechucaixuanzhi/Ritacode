# Optional project-local Step CLI for Windows x64. No changes to PATH or login.
$ErrorActionPreference = 'Stop'
$target = Join-Path $PSScriptRoot 'native\step'
if (Test-Path -LiteralPath $target) {
    if (!(Test-Path -LiteralPath (Join-Path $target 'step.exe') -PathType Leaf)) {
        throw 'Existing native\step is incomplete. Check it before reinstalling.'
    }
    Write-Output 'Step CLI already installed in native\step.'
    return
}
$cache = Join-Path $PSScriptRoot '.local'
New-Item -ItemType Directory -Path $cache -Force | Out-Null
$zip = Join-Path $cache 'step-0.2.0-windows-x64.zip'
$url = 'https://static-openapi.stepfun.com/stepcode/0.2.0/step-0.2.0-windows-x64.zip'
$sha256 = '9e5777f4af7c4e1e83d1e5d6a2b21b69042ebbf8e40ad17abf6d610122b1e333'
Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $sha256) {
    throw 'Step CLI archive checksum mismatch'
}
Expand-Archive -LiteralPath $zip -DestinationPath $target
if (!(Test-Path -LiteralPath (Join-Path $target 'step.exe') -PathType Leaf)) {
    throw 'Expected native\step\step.exe'
}
