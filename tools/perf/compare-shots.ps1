Add-Type -AssemblyName System.Drawing

$root = "E:\Zilux2开发\tools\perf\shots"
$before = Join-Path $root $args[0]
$after = Join-Path $root $args[1]

Get-ChildItem $before -Filter *.png | ForEach-Object {
    $a = Join-Path $before $_.Name
    $b = Join-Path $after $_.Name
    if (-not (Test-Path $b)) { "{0}: MISSING" -f $_.Name; return }

    $ia = [System.Drawing.Bitmap]::FromFile($a)
    $ib = [System.Drawing.Bitmap]::FromFile($b)
    if ($ia.Width -ne $ib.Width -or $ia.Height -ne $ib.Height) {
        "{0}: SIZE {1}x{2} vs {3}x{4}" -f $_.Name, $ia.Width, $ia.Height, $ib.Width, $ib.Height
        $ia.Dispose(); $ib.Dispose(); return
    }

    $sum = 0.0; $big = 0; $n = 0
    for ($y = 0; $y -lt $ia.Height; $y += 3) {
        for ($x = 0; $x -lt $ia.Width; $x += 3) {
            $pa = $ia.GetPixel($x, $y); $pb = $ib.GetPixel($x, $y)
            $d = [math]::Abs($pa.R - $pb.R) + [math]::Abs($pa.G - $pb.G) + [math]::Abs($pa.B - $pb.B)
            $sum += $d
            if ($d -gt 48) { $big++ }
            $n++
        }
    }
    $mean = $sum / $n
    $pct = 100.0 * $big / $n
    "{0,-22} mean={1,6:F2}  big%={2,5:F2}" -f $_.Name, $mean, $pct
    $ia.Dispose(); $ib.Dispose()
}
