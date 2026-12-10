param([switch]$Register, [switch]$ReviewProcess, [switch]$Preview, [string]$Icon)
$ErrorActionPreference = 'Stop'
$app = 'AntigravityCLI.DesktopNotify'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
if ($Register) {
    $key = "HKCU:\Software\Classes\AppUserModelId\$app"
    $null = New-Item -Path $key -Force
    $null = New-ItemProperty -Path $key -Name DisplayName -Value 'Antigravity CLI' -PropertyType String -Force
    $null = New-ItemProperty -Path $key -Name IconUri -Value $Icon -PropertyType String -Force
    return
}
if ($ReviewProcess) {
    $id = $PID
    for ($i = 0; $i -lt 9 -and $id; $i++) {
        $p = Get-CimInstance Win32_Process -Filter "ProcessId = $id"
        if ($p.Name -ieq 'agy.exe') { [Console]::Write($p.CommandLine); return }
        $id = $p.ParentProcessId
    }
    return
}
$reader = New-Object IO.StreamReader([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)
$notice = ConvertFrom-Json -InputObject $reader.ReadToEnd()
$xml = New-Object Xml.XmlDocument
$xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text/><text/><image placement="appLogoOverride"/></binding></visual></toast>')
$labels = $xml.GetElementsByTagName('text')
$labels[0].InnerText = [string]$notice.title
$labels[1].InnerText = [string]$notice.body
$xml.GetElementsByTagName('image')[0].SetAttribute('src', ([Uri]::new($Icon)).AbsoluteUri)
if ($Preview) { [Console]::Write($xml.OuterXml); return }
$null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime]
$null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType=WindowsRuntime]
$dom = [Windows.Data.Xml.Dom.XmlDocument]::new()
$dom.LoadXml($xml.OuterXml)
$toast = [Windows.UI.Notifications.ToastNotification]::new($dom)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show($toast)
