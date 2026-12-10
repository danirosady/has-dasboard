<?php
/**
 * API konfigurasi dashboard hydroponik.
 *
 * Menyimpan snapshot konfigurasi (broker, grup, main topic, deskripsi,
 * dan seluruh widget) sebagai JSON di server supaya konfigurasi tetap
 * persisten walaupun browser/localStorage dibersihkan.
 *
 * Metode:
 *   GET  -> membaca snapshot tersimpan (404 / {"config":null} bila belum ada)
 *   POST -> menyimpan snapshot baru (atomic write + file lock)
 *
 * Catatan keamanan:
 *   - File snapshot disimpan di folder di luar document root web, jadi
 *     tidak bisa diunduh langsung lewat browser.
 *   - Path absolut file server tidak pernah dikembalikan ke klien.
 *   - Payload divalidasi sebelum disimpan.
 */

declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate');

/* Folder penyimpanan: DI LUAR document root web (C:\laragon\www).
   Dipakai folder data Laragon supaya file snapshot tidak bisa diunduh
   langsung lewat browser. Kalau folder itu tidak writable, jatuh ke
   folder storage di dalam project (dilindungi .htaccess).

   __DIR__ = ...\laragon\www\dashboard-faperta\web\api
   dirname x4 -> ...\laragon, lalu folder data/ di bawahnya. */
function resolveStorageDir(): string
{
    $outside = dirname(dirname(dirname(dirname(__DIR__)))) . DIRECTORY_SEPARATOR . 'data'
        . DIRECTORY_SEPARATOR . 'dashboard-faperta';
    if (is_dir($outside) && is_writable($outside)) return $outside;

    $fallback = dirname(dirname(__DIR__)) . DIRECTORY_SEPARATOR . 'storage';
    if (is_dir($fallback) && is_writable($fallback)) return $fallback;

    return $outside;
}

define('STORAGE_DIR', resolveStorageDir());
define('STORAGE_FILE', STORAGE_DIR . DIRECTORY_SEPARATOR . 'dashboard-config.json');
define('MAX_BODY_BYTES', 4 * 1024 * 1024); /* 4 MB */

/* ── Helper ─────────────────────────────────────────────────── */

function respond(int $status, array $payload): void
{
    http_response_code($status);
    echo json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function ensureStorageDir(): void
{
    if (!is_dir(STORAGE_DIR)) {
        @mkdir(STORAGE_DIR, 0770, true);
    }
    if (!is_dir(STORAGE_DIR)) {
        respond(500, ['ok' => false, 'error' => 'Folder penyimpanan tidak dapat dibuat.']);
    }
}

function readRawBody(): string
{
    $raw = file_get_contents('php://input');
    if ($raw === false) {
        respond(400, ['ok' => false, 'error' => 'Body request tidak terbaca.']);
    }
    if (strlen($raw) > MAX_BODY_BYTES) {
        respond(413, ['ok' => false, 'error' => 'Payload terlalu besar.']);
    }
    return $raw;
}

/**
 * Validasi snapshot: harus punya daftar widget (array) dan grup.
 */
function validateSnapshot(array $data): array
{
    if (!isset($data['widgets']) || !is_array($data['widgets'])) {
        respond(422, ['ok' => false, 'error' => 'Payload tidak berisi daftar widget.']);
    }
    if (count($data['widgets']) > 500) {
        respond(422, ['ok' => false, 'error' => 'Jumlah widget melebihi batas.']);
    }
    if (isset($data['groups']) && !is_array($data['groups'])) {
        respond(422, ['ok' => false, 'error' => 'Daftar grup tidak valid.']);
    }

    foreach ($data['widgets'] as $widget) {
        if (!is_array($widget)) {
            respond(422, ['ok' => false, 'error' => 'Widget tidak valid.']);
        }
        if (isset($widget['id']) && !is_string($widget['id'])) {
            respond(422, ['ok' => false, 'error' => 'ID widget tidak valid.']);
        }
    }

    return $data;
}

/**
 * Tulis snapshot secara atomic: tulis ke file sementara di folder yang
 * sama, lalu rename. Rename bersifat atomic di filesystem yang sama,
 * jadi file utama tidak pernah terlihat dalam keadaan setengah tertulis.
 */
function writeSnapshot(string $json): void
{
    ensureStorageDir();

    $tmp = @tempnam(STORAGE_DIR, 'cfg');
    if ($tmp === false) {
        respond(500, ['ok' => false, 'error' => 'Tidak dapat membuat file sementara.']);
    }

    $handle = @fopen($tmp, 'wb');
    if ($handle === false) {
        @unlink($tmp);
        respond(500, ['ok' => false, 'error' => 'Tidak dapat membuka file sementara.']);
    }

    if (!flock($handle, LOCK_EX)) {
        fclose($handle);
        @unlink($tmp);
        respond(500, ['ok' => false, 'error' => 'Tidak dapat mengunci file penyimpanan.']);
    }

    $written = fwrite($handle, $json);
    fflush($handle);
    flock($handle, LOCK_UN);
    fclose($handle);

    if ($written === false || $written < strlen($json)) {
        @unlink($tmp);
        respond(500, ['ok' => false, 'error' => 'Gagal menulis konfigurasi.']);
    }

    if (!@rename($tmp, STORAGE_FILE)) {
        @unlink($tmp);
        respond(500, ['ok' => false, 'error' => 'Gagal menyimpan konfigurasi ke server.']);
    }

    @chmod(STORAGE_FILE, 0660);
}

/* ── Router ─────────────────────────────────────────────────── */

$method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');

if ($method === 'GET') {
    if (!is_file(STORAGE_FILE)) {
        respond(200, ['ok' => true, 'config' => null, 'storedAt' => null]);
    }

    $raw = @file_get_contents(STORAGE_FILE);
    if ($raw === false || trim($raw) === '') {
        respond(200, ['ok' => true, 'config' => null, 'storedAt' => null]);
    }

    $decoded = json_decode($raw, true);
    if (!is_array($decoded)) {
        respond(200, ['ok' => true, 'config' => null, 'storedAt' => null]);
    }

    respond(200, [
        'ok' => true,
        'config' => $decoded,
        'storedAt' => gmdate('c', (int) @filemtime(STORAGE_FILE)),
    ]);
}

if ($method === 'POST') {
    $raw = readRawBody();
    if (trim($raw) === '') {
        respond(400, ['ok' => false, 'error' => 'Body request kosong.']);
    }

    $data = json_decode($raw, true);
    if (!is_array($data)) {
        respond(400, ['ok' => false, 'error' => 'Payload bukan JSON yang valid.']);
    }

    $data = validateSnapshot($data);
    $data['storedAt'] = gmdate('c');

    $json = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if ($json === false) {
        respond(500, ['ok' => false, 'error' => 'Gagal mengubah konfigurasi menjadi JSON.']);
    }

    writeSnapshot($json);

    respond(200, ['ok' => true, 'storedAt' => $data['storedAt']]);
}

if ($method === 'DELETE') {
    if (is_file(STORAGE_FILE)) {
        @unlink(STORAGE_FILE);
    }
    respond(200, ['ok' => true, 'storedAt' => null]);
}

respond(405, ['ok' => false, 'error' => 'Metode HTTP tidak didukung.']);
