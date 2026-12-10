param(
    [Parameter(Position=0)][ValidateSet('doctor')][string]$Action,
    [switch]$DryRun, [switch]$Force, [switch]$Uninstall,
    [string]$Offline, [string]$Ref = 'main', [switch]$Report,
    [string]$ProfileName
)
$ErrorActionPreference = 'Stop'
if ($Ref -notmatch '^[a-zA-Z0-9][a-zA-Z0-9._/-]*$') { throw 'Invalid Git ref' }
$block = 'deepseek'
$forward = @()
if ($Action) { $forward += $Action }
if ($DryRun) { $forward += '--dry-run' }
if ($Force) { $forward += '--force' }
if ($Uninstall) { $forward += '--uninstall' }
if ($Report) { $forward += '--report' }
if ($ProfileName) { $forward += @('--profile',$ProfileName) }
if ($Offline) { $Offline = (Resolve-Path -LiteralPath $Offline).Path; $forward += @('--offline',$Offline) }
$forward += @('--ref',$Ref)
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('agent-plugins-' + [guid]::NewGuid())
$null = New-Item $tmp -ItemType Directory
try {
    $here = $null
    if ($Offline -and (Test-Path (Join-Path $Offline "$block/manage.mjs"))) { $here = Join-Path $Offline $block }
    elseif ($PSScriptRoot -and $Ref -eq 'main' -and (Test-Path (Join-Path $PSScriptRoot 'manage.mjs'))) { $here = $PSScriptRoot }
    if (!$here) {
        if ($Offline) { throw 'Offline kit needs the source block.' }
        $repo = Join-Path $tmp 'repo'
        git clone -q --depth 1 --filter=blob:none --sparse --branch $Ref https://github.com/dawn0608/agent-plugins.git $repo
        if ($LASTEXITCODE) { throw 'Cannot download source.' }
        git -C $repo sparse-checkout set $block
        if ($LASTEXITCODE) { throw 'Cannot check out block.' }
        $here = Join-Path $repo $block
    }
    $manager = Join-Path $here 'manage.mjs'
    if (Get-Command node -ErrorAction SilentlyContinue) { & node $manager @forward }
    elseif (Get-Command bun -ErrorAction SilentlyContinue) { & bun $manager @forward }
    else {
        $desktop = @("$env:LOCALAPPDATA/Programs/DeepSeek Harness/DeepSeek Harness.exe","$env:ProgramFiles/DeepSeek Harness/DeepSeek Harness.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
        if (!$desktop) { Write-Output 'DSH runtime missing: skipped.'; return }
        $prior = $env:ELECTRON_RUN_AS_NODE
        try { $env:ELECTRON_RUN_AS_NODE='1'; & $desktop $manager @forward } finally { $env:ELECTRON_RUN_AS_NODE=$prior }
    }
    if ($LASTEXITCODE) { throw "$block installer failed ($LASTEXITCODE)." }
} finally { Remove-Item -LiteralPath $tmp -Force -Recurse }
