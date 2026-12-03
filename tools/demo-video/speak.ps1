param([string]$Voice, [string]$InFile, [string]$OutFile, [int]$Rate = 22050)
# Turns the text in $InFile into a mono 16-bit wave file with a voice that is already installed in Windows.
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SelectVoice($Voice)
$s.Rate = -1
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo($Rate, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$s.SetOutputToWaveFile($OutFile, $fmt)
$s.Speak([System.IO.File]::ReadAllText($InFile, [System.Text.Encoding]::UTF8))
$s.Dispose()
