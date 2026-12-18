# 亿阅 Windows 离线语音工作进程
# 通过标准输入读取 ASCII 的 JSON 行（文本与路径使用 Base64 传递，避免代码页问题），
# 调用系统自带的 System.Speech (SAPI) 将句子合成为 16kHz 单声道 WAV 文件。
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$OutputEncoding = [Console]::OutputEncoding

function Write-Json($obj) {
  $json = $obj | ConvertTo-Json -Compress -Depth 4
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}
function Decode-B64([string]$s) {
  if ([string]::IsNullOrEmpty($s)) { return '' }
  return [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($s))
}

try {
  Add-Type -AssemblyName System.Speech
  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
} catch {
  Write-Json @{ ev = 'fatal'; msg = $_.Exception.Message }
  exit 1
}

Write-Json @{ ev = 'ready' }

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Trim().Length -eq 0) { continue }
  $id = ''
  try {
    $cmd = $line | ConvertFrom-Json
    $id = [string]$cmd.id
    if ($cmd.cmd -eq 'list') {
      $voices = @()
      foreach ($v in $synth.GetInstalledVoices()) {
        if (-not $v.Enabled) { continue }
        $vi = $v.VoiceInfo
        $voices += [pscustomobject]@{
          name    = [string]$vi.Name
          culture = [string]$vi.Culture.Name
          gender  = [string]$vi.Gender
          age     = [string]$vi.Age
          desc    = [string]$vi.Description
        }
      }
      Write-Json @{ ev = 'voices'; id = $id; voices = @($voices) }
    }
    elseif ($cmd.cmd -eq 'speak') {
      $text = Decode-B64 $cmd.textB64
      $outPath = Decode-B64 $cmd.outB64
      if ($cmd.voiceB64) {
        $vn = Decode-B64 $cmd.voiceB64
        if ($vn.Length -gt 0) { $synth.SelectVoice($vn) }
      }
      $rate = [int]$cmd.rate
      if ($rate -lt -10) { $rate = -10 }
      if ($rate -gt 10) { $rate = 10 }
      $synth.Rate = $rate
      $fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(
        16000,
        [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
        [System.Speech.AudioFormat.AudioChannel]::Mono)
      if (Test-Path -LiteralPath $outPath) { Remove-Item -LiteralPath $outPath -Force }
      $synth.SetOutputToWaveFile($outPath, $fmt)
      try { $synth.Speak($text) } finally { $synth.SetOutputToNull() }
      $len = 0
      if (Test-Path -LiteralPath $outPath) { $len = (Get-Item -LiteralPath $outPath).Length }
      Write-Json @{ ev = 'ok'; id = $id; bytes = [int64]$len }
    }
    elseif ($cmd.cmd -eq 'quit') {
      break
    }
    else {
      Write-Json @{ ev = 'err'; id = $id; msg = 'unknown command' }
    }
  } catch {
    try { $synth.SetOutputToNull() } catch { }
    Write-Json @{ ev = 'err'; id = $id; msg = $_.Exception.Message }
  }
}
try { $synth.Dispose() } catch { }
