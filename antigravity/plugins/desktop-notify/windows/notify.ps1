param([switch]$Register, [switch]$Preview, [string]$Icon)
$ErrorActionPreference = 'Stop'
$app = 'AntigravityCLI.DesktopNotify'
$iconPath = if ($Icon) { [IO.Path]::GetFullPath($Icon) } else { '' }
if ($Register) {
    $key = "HKCU:\Software\Classes\AppUserModelId\$app"
    $null = New-Item -Path $key -Force
    $null = New-ItemProperty -Path $key -Name DisplayName -Value 'Antigravity CLI' -PropertyType String -Force
    if ($iconPath) {
        $null = New-ItemProperty -Path $key -Name IconUri -Value $iconPath -PropertyType String -Force
    }
    return
}
$reader = New-Object IO.StreamReader([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
$raw = $reader.ReadToEnd().TrimStart([char]0xFEFF).Trim()
if ([string]::IsNullOrWhiteSpace($raw)) { return }
$notice = ConvertFrom-Json -InputObject $raw
$xml = New-Object Xml.XmlDocument
$xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text/><text/></binding></visual></toast>')
$binding = $xml.GetElementsByTagName('binding')[0]
$labels = $xml.GetElementsByTagName('text')
$labels[0].InnerText = ([string]$notice.title) -replace '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]', ''
$labels[1].InnerText = ([string]$notice.body) -replace '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]', ''
if ($iconPath -and (Test-Path -LiteralPath $iconPath)) {
    $img = $xml.CreateElement('image')
    $img.SetAttribute('placement', 'appLogoOverride')
    $img.SetAttribute('src', ([Uri]::new($iconPath)).AbsoluteUri)
    $null = $binding.AppendChild($img)
}
if ($Preview) {
    $bytes = [Text.Encoding]::UTF8.GetBytes($xml.OuterXml)
    $stdout = [Console]::OpenStandardOutput()
    $stdout.Write($bytes, 0, $bytes.Length)
    $stdout.Flush()
    return
}
$null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime]
$null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType=WindowsRuntime]
$dom = [Windows.Data.Xml.Dom.XmlDocument]::new()
$dom.LoadXml($xml.OuterXml)
$toast = [Windows.UI.Notifications.ToastNotification]::new($dom)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show($toast)
