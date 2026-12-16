# Build a small windowed launcher with the framework compiler included in Windows.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$launcher = Join-Path $root 'Kokoro Studio.exe'
$icon = Join-Path $PSScriptRoot 'kokoro.ico'
if (-not (Test-Path -LiteralPath $compiler)) {
    throw 'Windows .NET Framework compiler missing. The CMD launcher is still available.'
}
Add-Type -AssemblyName System.Drawing
# A multi-resolution icon made from the same waveform heart as the Studio masthead.
function New-KokoroIconLayer([int]$size) {
    $bmp = [System.Drawing.Bitmap]::new($size, $size)
    $canvas = [System.Drawing.Graphics]::FromImage($bmp)
    $bg = [System.Drawing.Drawing2D.GraphicsPath]::new()
    $base = [System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml('#201936'))
    $glow = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
        [System.Drawing.Point]::new(0, 4), [System.Drawing.Point]::new(0, 60),
        [System.Drawing.ColorTranslator]::FromHtml('#E9CEFF'),
        [System.Drawing.ColorTranslator]::FromHtml('#9D70FF'))
    $pen = [System.Drawing.Pen]::new($glow, 3.75)
    $memory = [System.IO.MemoryStream]::new()
    try {
        $canvas.SmoothingMode = 'AntiAlias'
        $canvas.ScaleTransform(($size/64.0), ($size/64.0))
        $bg.AddArc(0, 0, 30, 30, 180, 90)
        $bg.AddArc(34, 0, 30, 30, 270, 90)
        $bg.AddArc(34, 34, 30, 30, 0, 90)
        $bg.AddArc(0, 34, 30, 30, 90, 90)
        $bg.CloseFigure()
        $canvas.FillPath($base, $bg)
        $pen.StartCap = $pen.EndCap = 'Round'
        $tops = @(25, 16, 12, 15, 21, 15, 12, 16, 25)
        for ($i = 0; $i -lt $tops.Length; $i++) {
            $x = 8 + $i * 6
            $canvas.DrawLine($pen, $x, $tops[$i], $x, (53 - [Math]::Abs(4-$i) * 5))
        }
        $bmp.Save($memory, [System.Drawing.Imaging.ImageFormat]::Png)
        return ,$memory.ToArray()
    } finally {
        foreach ($resource in $memory, $pen, $glow, $base, $bg, $canvas, $bmp) { $resource.Dispose() }
    }
}
$sizes = @(16,24,32,48,64,128,256)
$layers = @()
foreach ($size in $sizes) { $layers += ,(New-KokoroIconLayer $size) }
$writer = [System.IO.BinaryWriter]::new([System.IO.File]::Create($icon))
try {
    $writer.Write([uint16]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]$sizes.Length)
    $position = 6 + 16 * $sizes.Length
    for ($i = 0; $i -lt $sizes.Length; $i++) {
        $writer.Write([byte]($sizes[$i] % 256))
        $writer.Write([byte]($sizes[$i] % 256))
        $writer.Write([uint16]0)
        $writer.Write([uint16]1)
        $writer.Write([uint16]32)
        $writer.Write([uint32]$layers[$i].Length)
        $writer.Write([uint32]$position)
        $position += $layers[$i].Length
    }
    foreach ($layer in $layers) { $writer.Write([byte[]]$layer) }
} finally {
    $writer.Dispose()
}
& $compiler /nologo /target:winexe /optimize+ /reference:System.Windows.Forms.dll "/win32icon:$icon" "/out:$launcher" (Join-Path $PSScriptRoot 'Launcher.cs')
if ($LASTEXITCODE -ne 0) { throw 'Launcher build failed.' }
Write-Host "Built $launcher"
