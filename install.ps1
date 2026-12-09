param([string]$Offline)
& {
    $ErrorActionPreference = 'Stop'
    $version = '@TAG@'
    if (-not [Environment]::Is64BitOperatingSystem) { throw '64-bit Windows is required.' }
    $asset = 'agy-footer-windows-x64.zip'
    $base = "https://github.com/dawn0608/agy-footer/releases/download/$version"
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ('agy-footer-' + [guid]::NewGuid())
    $null = New-Item -Path $tmp -ItemType Directory
    try {
        foreach ($name in @($asset, "$asset.sha256")) {
            $dest = Join-Path $tmp $name
            if ($Offline) { Copy-Item -LiteralPath (Join-Path $Offline $name) -Destination $dest }
            else { Invoke-WebRequest -UseBasicParsing -Uri "$base/$name" -OutFile $dest }
        }
        $zip = Join-Path $tmp $asset
        $expected = ((Get-Content -LiteralPath "$zip.sha256" -Raw).Trim() -split '\s+')[0]
        if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $expected) { throw 'SHA-256 mismatch.' }
        $payload = Join-Path $tmp 'pkg'
        Expand-Archive -LiteralPath $zip -DestinationPath $payload
        if ((Get-Content -LiteralPath (Join-Path $payload 'VERSION') -Raw).Trim() -ne $version) { throw 'Release version mismatch.' }
        & (Join-Path $payload 'agy-render.exe') --install $payload
        if ($LASTEXITCODE -ne 0) { throw "agy-footer installer exited with $LASTEXITCODE." }
    } finally { Remove-Item -LiteralPath $tmp -Recurse -Force }
}
