# Menambahkan listener WebSockets (port 9001) ke broker Mosquitto.
# Jalankan sebagai Administrator. Backup config dibuat otomatis.
# Hasil ditulis ke broker\apply-result.txt
$ErrorActionPreference = "Continue"
$log = "C:\laragon\www\dashboard-faperta\broker\apply-result.txt"
"Dimulai $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')" | Set-Content $log

function Write-Log($msg) {
    $msg | Out-String | Tee-Object -FilePath $log -Append
}

$conf = "C:\Program Files\mosquitto\mosquitto.conf"
$block = "C:\laragon\www\dashboard-faperta\broker\mosquitto-websockets.conf"
$marker = "# Hydroponic dashboard (BPVP x Faperta Unmul): MQTT over WebSockets"
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$backup = "C:\Users\Zbook\mosquitto.conf.bak-$stamp"

try {
    Copy-Item $conf $backup -Force
    Write-Log "Backup: $backup"

    # Buang blok lama (jika ada) supaya file tidak menumpuk
    $lines = Get-Content $conf
    $hit = $lines | Select-String -SimpleMatch $marker | Select-Object -First 1
    if ($hit) {
        $cut = $hit.LineNumber - 2   # buang juga baris "# ====" di atas marker
        if ($cut -lt 1) { $cut = 1 }
        $lines = $lines[0..($cut - 1)]
        Write-Log "Blok lama dihapus (baris $cut)."
    }
    $text = ($lines -join "`r`n").TrimEnd() + "`r`n`r`n"
    $text += (Get-Content $block -Raw)
    Set-Content -Path $conf -Value $text -Encoding ASCII
    Write-Log "Blok WebSockets (versi final) ditulis ke $conf"

    Write-Log "Memvalidasi config..."
    $testOut = & "C:\Program Files\mosquitto\mosquitto.exe" -c $conf --test-config 2>&1
    Write-Log ($testOut | Out-String)
    if ($LASTEXITCODE -ne 0) {
        Copy-Item $backup $conf -Force
        Write-Log "GAGAL: config tidak valid, file asli dikembalikan."
        exit 1
    }

    Write-Log "Restart service mosquitto..."
    Restart-Service mosquitto
    Start-Sleep -Seconds 3

    $listening = Get-NetTCPConnection -State Listen -LocalPort 9001 -ErrorAction SilentlyContinue
    if ($listening) {
        Write-Log "OK - port 9001 LISTENING (WebSockets aktif)."
    } else {
        Write-Log "PERINGATAN - port 9001 belum listening."
    }
    Write-Log "SELESAI"
} catch {
    Write-Log "ERROR: $($_.Exception.Message)"
    exit 1
}
