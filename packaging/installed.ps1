$ErrorActionPreference='Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {throw 'Hosted runner only'}
Get-PSDrive -PSProvider FileSystem | Select-Object Name,Root
$version=(Get-Content package.json -Raw|ConvertFrom-Json).version
$name="Ritacode-Setup-$version-x64.exe"
$exe=(Resolve-Path "release\$name").Path
$dst='C:\Rita 中文\Ritacode'
$key='HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Ritacode'
$link=Join-Path ([Environment]::GetFolderPath('Programs')) 'Ritacode\Ritacode.lnk'
function Run-Installer($file,$params){
 $p=Start-Process -FilePath $file -ArgumentList $params -WindowStyle Hidden -PassThru -Wait
 if($p.ExitCode){throw "$file failed $($p.ExitCode)"}
}
if((Test-Path $dst) -or (Test-Path $key)){throw 'Not clean'}
Run-Installer $exe "/S /D=$dst"
if((Get-ItemProperty $key).DisplayVersion -ne $version -or !(Test-Path $link)){throw 'Install registration failed'}
Set-Content "$dst\unrelated.txt" 'keep'
Run-Installer $exe "/S /D=$dst"
./packaging/live.ps1 -AppRoot "$dst\resources\app"
Run-Installer "$dst\Uninstall.exe" '/S'
if((Test-Path "$dst\Ritacode.exe") -or (Test-Path $key) -or (Test-Path $link) -or !(Test-Path "$dst\unrelated.txt")){throw 'Uninstall failed'}
$sha=(Get-FileHash $exe).Hash.ToLower()
"$sha  $name" | Tee-Object -FilePath release/SHA256SUMS.txt
