[CmdletBinding()]
param(
    # 目标时间，格式 yyyy-MM-dd HH:mm。留空则用状态文件里记录的时间；首次留空会自动设为当前时间 + DelayMinutes
    [string]$TriggerAt = '',
    # 首次运行未传参数时，从当前时间往后延迟多少分钟触发
    [int]$DelayMinutes = 2
)

[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Stop'

$statePath = Join-Path $env:TEMP 'work-assistant-test-monitor.state'

function Write-MonitorResult {
    param(
        [Parameter(Mandatory = $true)][bool]$Matched,
        [Parameter(Mandatory = $true)][string]$Message
    )

    $payload = @{
        matched = $Matched
        title = '工作助手监控测试'
        message = $Message
    } | ConvertTo-Json -Compress
    [Console]::Out.WriteLine("WA_MONITOR $payload")
}

function ConvertTo-TargetTime {
    param([string]$Text)

    $formats = @('yyyy-MM-dd HH:mm', 'yyyy-MM-dd HH:mm:ss')
    foreach ($format in $formats) {
        $parsed = [DateTime]::MinValue
        $ok = [DateTime]::TryParseExact(
            $Text.Trim(),
            [string]$format,
            [System.Globalization.CultureInfo]::InvariantCulture,
            [System.Globalization.DateTimeStyles]::AllowWhiteSpaces,
            [ref]$parsed
        )
        if ($ok) { return $parsed }
    }
    return $null
}

try {
    $target = $null

    if ($TriggerAt -and $TriggerAt.Trim()) {
        # 显式传参：以参数为准，并写入状态文件，保证后续轮次判断同一个节点
        $target = ConvertTo-TargetTime -Text $TriggerAt
        if ($null -eq $target) {
            throw "TriggerAt 必须是 yyyy-MM-dd HH:mm 格式，当前值：$TriggerAt"
        }
        Set-Content -Path $statePath -Value $target.ToString('yyyy-MM-dd HH:mm:ss') -Encoding ASCII
    }
    elseif (Test-Path -LiteralPath $statePath) {
        # 未传参：沿用上一次确定的节点，避免每轮重新计时导致永远不触发
        $saved = (Get-Content -LiteralPath $statePath -Raw).Trim()
        $target = ConvertTo-TargetTime -Text $saved
        if ($null -eq $target) {
            Remove-Item -LiteralPath $statePath -Force
            throw "状态文件内容不是合法时间（$saved），已删除，请重新执行或显式传入参数"
        }
    }
    else {
        # 首次运行且未传参：从当前时间起算 DelayMinutes 分钟后触发
        $target = (Get-Date).AddMinutes($DelayMinutes)
        Set-Content -Path $statePath -Value $target.ToString('yyyy-MM-dd HH:mm:ss') -Encoding ASCII
    }

    $now = Get-Date
    if ($now -lt $target) {
        $remainingSeconds = [long][Math]::Ceiling(($target - $now).TotalSeconds)
        Write-MonitorResult -Matched $false -Message "未到触发时间 $($target.ToString('yyyy-MM-dd HH:mm:ss'))，剩余 $remainingSeconds 秒"
    }
    else {
        Write-MonitorResult -Matched $true -Message "测试节点已到达：$($target.ToString('yyyy-MM-dd HH:mm:ss'))。如果你看到这条系统通知，说明监控触发链路正常。"
    }
}
catch {
    [Console]::Error.WriteLine("测试监控参数或执行异常：$($_.Exception.Message)")
    exit 1
}
