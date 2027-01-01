# Server lokal pengelola tablet

Memantau dan mengatur banyak tablet FreeKiosk dari satu PC di jaringan yang sama. Server ini memakai
protokol cloud yang sudah ada di aplikasi, yang diaktifkan lewat
`CLOUD_ENABLED` di `src/config/features.ts`. APK yang di-build dengan nilai `false` tidak bisa didaftarkan.

Butuh Node.js 24 atau lebih baru, tanpa `npm install`.

```bash
node server/server.mjs                    # jalankan, port 8090
node server/server.mjs --reset-password   # buat kata sandi admin baru, lalu jalankan
node server/check.mjs                     # tes otomatis
```

Kata sandi admin tampil sekali di terminal saat pertama dijalankan. `PORT` dan `DATA_DIR` bisa diatur
lewat environment variable. Data disimpan di `server/data/` (tidak ikut git); cadangkan folder ini,
karena tanpa isinya semua tablet harus didaftarkan ulang.

## Persiapan PC

- Beri PC alamat IP tetap di router (reservasi DHCP). Tablet menyimpan alamat server, jadi kalau
  IP berubah, tablet tidak bisa menemukannya lagi.
- Izinkan port 8090 di Windows Firewall, dari PowerShell **sebagai Administrator**:

  ```powershell
  New-NetFirewallRule -DisplayName "Kiosk Server" -Direction Inbound -Protocol TCP -LocalPort 8090 -Action Allow -Profile Private -RemoteAddress LocalSubnet
  ```

## Memasang di server dengan Docker Compose

Untuk server yang sudah memakai Traefik (network `net`, resolver `myresolver`):

```bash
cp .env.example .env            # isi KIOSK_HOST, domain yang akan disimpan tablet
docker compose up -d --build
docker compose logs kiosk       # kata sandi admin pertama
```

Arahkan DNS domain itu ke server dengan **proxy Cloudflare aktif** (akses langsung tanpa Cloudflare ditolak)
dan mode SSL/TLS **Full** atau **Full (strict)**, lalu isi `KIOSK_PUBLIC=true` dan jalankan `docker compose up -d` lagi.
Dashboard jadi bisa dibuka dari internet lewat HTTPS, jadi pakai kata sandi yang kuat.

**Pindah server tanpa daftar ulang:** hentikan container, salin isi volume `kiosk-server_data` ke server baru,
jalankan di sana dengan `KIOSK_HOST` yang sama, lalu ubah DNS-nya. Jangan jalankan keduanya bersamaan.

## Mendaftarkan tablet

Pilih **Tambah tablet** di dashboard, lalu isi alamat server dan token di tablet, atau jalankan perintah
ADB yang ditampilkan. Satu token bisa dipakai banyak tablet. **Pendaftaran menghapus pengaturan
FreeKiosk yang ada di tablet itu.**

Tablet melapor setiap 30 detik, dan server menahan laporan itu sampai 25 detik: perintah dan pengaturan yang dikirim selama ditahan langsung sampai, yang lain paling lama sekitar 30 detik. Perintah yang belum
diambil dalam 10 menit dibatalkan. Screenshot perlu "Izinkan screenshot jarak jauh" diaktifkan dulu.

## Halaman uji

`http://<alamat server>:8090/demo` adalah halaman contoh untuk dipakai saat web aslinya offline: jam, tombol
sentuh, dan kolom scan. Tidak ada data yang disimpan. Pasang dan ganti lagi lewat **Ubah pengaturan → Alamat web**.

## Update aplikasi tablet

Menu akun → **Update aplikasi**: unggah APK FreeKiosk, lalu pilih cara pasangnya.

- **Otomatis**: dipasang di luar jam jadwal layar (jamnya tetap dipakai walau jadwalnya dimatikan),
  saat tablet dicas atau baterainya minimal 30%. Satu tablet dulu; yang lain menyusul setelah tablet itu
  melapor dengan versi baru. Kalau tablet pertama tidak kembali, sisanya tidak disentuh.
- **Pasang sekarang**: langsung dikirim, jam berapa pun.

Syaratnya: tablet Device Owner, server diakses lewat HTTPS, APK ditandatangani kunci yang sama dengan
yang terpasang, dan `versionCode` serta `versionName` di `android/app/build.gradle` dinaikkan. Tablet
dibandingkan dari `versionName`, jadi APK dengan nama versi yang sama tidak dianggap update.

## Batasan

- **Tanpa Traefik, hanya untuk jaringan lokal tepercaya.** Koneksinya HTTP tanpa enkripsi, termasuk kata sandi admin dan
  PIN baru. Jangan buka port ini ke internet.
- Tidak bisa memasang APK: aplikasi sengaja menolak APK yang diunduh tanpa HTTPS.
- Playlist digital signage tidak didukung.

## Pemulihan darurat (tanpa server dan internet)

Kalau server mati atau jaringan putus, kunci kiosk bisa dibuka atau dipasang lagi lewat kabel USB:

```
server\kiosk-darurat.cmd buka  <PIN>
server\kiosk-darurat.cmd kunci <PIN>
```

Syaratnya: USB debugging tetap aktif di tablet, dan laptop yang dipakai **sudah pernah diizinkan**
("Allow USB debugging") sebelum tablet dikunci. Selama kunci kiosk aktif, tablet tidak menampilkan
dialog izin itu untuk laptop baru. Tanpa laptop, buka layar PIN dengan Volume Atas 5 kali.

## Keamanan dan tablet hilang

Di **Detail** tablet:

- **Paksa kunci**: kunci kiosk dinyalakan, dan setiap kali dimatikan di tablet (lewat PIN), server
  menyalakannya lagi dalam beberapa detik. Tidak berlaku selama FreeKiosk ditutup lewat
  *Exit Kiosk Mode*, karena tablet berhenti melapor sampai FreeKiosk terbuka lagi.
- **Laporkan hilang**: tablet dikunci pada halaman merah berisi pesan, kecerahan penuh, layar
  selalu menyala, jadwal layar dimatikan, dan pesannya diucapkan setiap 2 menit. **Tablet sudah
  ditemukan** mengembalikan alamat web, kecerahan, dan jadwal sebelumnya; kunci kiosk tetap aktif.
- **Lokasi terakhir**: dilaporkan aplikasi (versi dengan laporan lokasi) dan ditautkan ke peta.
  Sebagai Device Owner, aplikasi menyalakan izin dan layanan lokasi sendiri. Lokasi baru terlihat
  selama tablet bisa menjangkau server; di staging itu berarti masih di WiFi sekolah.
