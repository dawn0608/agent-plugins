param([switch]$Unlink)
$ErrorActionPreference = 'Stop'
$marker = Join-Path $env:USERPROFILE '.gemini/antigravity-cli/footer-status/active-renderer'
if (!(Test-Path -LiteralPath $marker)) { throw 'Install agy-footer v1.1.0 or later first.' }
$renderer = [IO.File]::ReadAllText($marker).TrimEnd()
if ($Unlink) { & $renderer --unlink } else { & $renderer --link (Split-Path $PSScriptRoot -Parent) }
exit $LASTEXITCODE
