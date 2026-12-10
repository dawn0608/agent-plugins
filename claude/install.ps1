param(
    [Parameter(Position=0)][ValidateSet('doctor')][string]$Action,
    [switch]$DryRun, [switch]$Force, [switch]$Uninstall,
    [string]$Offline, [string]$Ref = 'main', [switch]$Report,
    [string]$ProfileName
)
$ErrorActionPreference = 'Stop'
if ($Ref -notmatch '^[a-zA-Z0-9][a-zA-Z0-9._/-]*$') { throw 'Invalid Git ref' }
$block = 'claude'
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
        git -C $repo sparse-checkout set $block '.claude-plugin'
        if ($LASTEXITCODE) { throw 'Cannot check out block.' }
        $here = Join-Path $repo $block
    }
    $manager = Join-Path $here 'manage.mjs'
    if (Get-Command node -ErrorAction SilentlyContinue) { & node $manager @forward }
    elseif (Get-Command bun -ErrorAction SilentlyContinue) { & bun $manager @forward }
    else {
        if (!(Get-Command claude -ErrorAction SilentlyContinue)) { Write-Output 'claude missing: skipped.'; return }
        $name = 'claude-notify-windows-x64.zip'
        foreach ($asset in @($name,"$name.sha256")) {
            $dest = Join-Path $tmp $asset
            if ($Offline) { Copy-Item -LiteralPath (Join-Path $Offline $asset) $dest }
            else { Invoke-WebRequest -UseBasicParsing "https://github.com/dawn0608/agent-plugins/releases/download/claude-notify-v0.1.1/$asset" -OutFile $dest }
        }
        $zip = Join-Path $tmp $name
        if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne ((Get-Content "$zip.sha256" -Raw).Trim() -split '\s+')[0]) { throw 'SHA-256 mismatch.' }
        Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $tmp 'pkg')
        $prior = $env:BUN_BE_BUN
        try { $env:BUN_BE_BUN='1'; & (Join-Path $tmp 'pkg/claude-notify.exe') $manager @forward } finally { $env:BUN_BE_BUN=$prior }
    }
    if ($LASTEXITCODE) { throw "$block installer failed ($LASTEXITCODE)." }
} finally { Remove-Item -LiteralPath $tmp -Force -Recurse }
