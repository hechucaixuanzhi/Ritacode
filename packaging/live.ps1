param([string]$AppRoot=(Get-Location).Path)
$ErrorActionPreference='Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Disposable runner only' }
$base='C:\rita-test'
New-Item -ItemType Directory -Force $base|Out-Null
function Get-VerifiedFile($url,$file,$hash) {
  curl.exe --retry 2 -fsSL $url -o $file
  if($LASTEXITCODE){throw "download failed $file"}
  if((Get-FileHash -LiteralPath $file).Hash -ne $hash){throw "digest mismatch $file"}
}
Get-VerifiedFile 'https://github.com/anomalyco/opencode/releases/download/v1.19.6/opencode-windows-x64.zip' "$base\cli.zip" 'fa31c9ec0bac7611ab12699ef8e2fc4c173fb95ac977b09b189b255b8f559bcc'
Get-VerifiedFile 'https://github.com/ggml-org/llama.cpp/releases/download/b13413/llama-b13413-bin-win-cpu-x64.zip' "$base\lm.zip" '45d96dc05c6401bf543b2434da79616cd6bd4bfc51f573853abae9520df5641c'
Get-VerifiedFile 'https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/9217f5db79a29953eb74d5343926648285ec7e67/qwen2.5-0.5b-instruct-q4_k_m.gguf' "$base\model.gguf" '74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db'
Expand-Archive "$base\cli.zip" "$base\cli" -Force
Expand-Archive "$base\lm.zip" "$base\lm" -Force
$env:PATH=(Get-ChildItem "$base\cli" -Filter opencode.exe -Recurse)[0].DirectoryName+';'+$env:PATH
$env:OPENCODE_CONFIG="$base\opencode.json"
$env:OPENCODE_DISABLE_AUTOUPDATE='1'
$env:OPENCODE_DISABLE_MODELS_FETCH='1'
$env:OPENCODE_DISABLE_DEFAULT_PLUGINS='1'
'{"enabled_providers":["localtest"],"provider":{"localtest":{"npm":"@ai-sdk/openai-compatible","name":"Local CPU","options":{"baseURL":"http://127.0.0.1:18745/v1","apiKey":"unused"},"models":{"qwen":{"name":"Qwen","limit":{"context":16384,"output":128}}}}},"model":"localtest/qwen","small_model":"localtest/qwen","permission":"deny","autoupdate":false}' | Set-Content $env:OPENCODE_CONFIG -Encoding utf8NoBOM
$server=(Get-ChildItem "$base\lm" -Recurse -Filter llama-server.exe)[0].FullName
Start-Process -FilePath $server -ArgumentList "-m $base\model.gguf --alias qwen -c 16384 -np 1 --port 18745 --host 127.0.0.1 --temp 0 -t 3" -WindowStyle Hidden -RedirectStandardError "$base\inference.log"
try{
  for($i=0;$i -lt 60;$i++){try{if((Invoke-RestMethod 'http://127.0.0.1:18745/health').status -eq 'ok'){break}}catch{}; Start-Sleep 1}
  if($i -eq 60){throw 'CPU model offline'}
  node packaging/live.mjs "$AppRoot"
  if($LASTEXITCODE){throw 'real model check failed'}
}finally{
 Get-Content "$base\inference.log" -Tail 12
}
