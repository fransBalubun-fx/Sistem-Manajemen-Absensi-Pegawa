# Sistem Manajemen Absensi Pegawai

Aplikasi absensi berbasis web dengan **validasi lokasi GPS**: pegawai hanya bisa absen masuk/pulang bila berada dalam radius tertentu dari koordinat kantor.

- **Frontend:** HTML + CSS + JavaScript (tanpa build), dijalankan lewat **GitHub Pages**
- **Database & login:** **Supabase** (PostgreSQL + Auth), online
- **Pengecekan radius:** dilakukan di **server database** (bukan hanya di browser)

## Fitur

- Daftar / masuk pegawai
- Absen masuk & pulang (wajib dalam radius kantor, akurasi GPS dibatasi)
- Riwayat absensi per bulan
- Admin: rekap per rentang tanggal + unduh CSV
- Admin: aktif/nonaktifkan pegawai
- Admin: atur koordinat kantor, radius, batas akurasi GPS, zona waktu

## Struktur

```
index.html
css/style.css
js/app.js
js/config.js          <- isi URL & anon key Supabase
supabase/schema.sql   <- jalankan di Supabase SQL Editor
```

## Cara Pasang

### 1. Buat proyek Supabase
1. Daftar di https://supabase.com lalu buat **New project** (gratis).
2. Buka **SQL Editor → New query**, tempel seluruh isi `supabase/schema.sql`, klik **Run**.

### 2. Isi `js/config.js`
Di Supabase: **Project Settings → API**. Salin:
- **Project URL** → `SUPABASE_URL`
- **anon public key** → `SUPABASE_ANON_KEY`

> Kunci `anon` aman ada di GitHub karena data dilindungi RLS. **Jangan pernah** memasukkan kunci `service_role`.

### 3. Atur Auth (disarankan untuk uji coba)
**Authentication → Providers → Email**: untuk uji awal, matikan *Confirm email* agar pendaftaran langsung bisa masuk. Untuk penggunaan sebenarnya, sebaiknya dinyalakan kembali.

Di **Authentication → URL Configuration**, isi *Site URL* dengan alamat GitHub Pages Anda (langkah 5).

### 4. Unggah ke GitHub
Di repository, **Add file → Upload files**, unggah seluruh isi folder ini (`index.html`, `css/`, `js/`, `supabase/`, `README.md`), lalu **Commit changes**.

### 5. Aktifkan GitHub Pages
**Settings → Pages → Source: Deploy from a branch → Branch: `main` / `(root)` → Save.**
Tunggu 1–2 menit. Alamatnya biasanya:
`https://fransbalubun-fx.github.io/Sistem-Manajemen-Absensi-Pegawa/`

> GPS di browser hanya jalan di HTTPS. GitHub Pages sudah HTTPS, jadi aman.

### 6. Buat admin pertama
1. Buka aplikasi, klik **Daftar**, daftarkan akun Anda.
2. Di Supabase **SQL Editor**, jalankan (ganti emailnya):
   ```sql
   update public.profiles set role = 'admin'
   where id = (select id from auth.users where email = 'EMAIL_ANDA@contoh.com');
   ```
3. Muat ulang aplikasi. Tab **Rekap, Pegawai, Kantor** akan muncul.

### 7. Atur lokasi kantor
Tab **Kantor** → berdiri di kantor lalu klik **Pakai lokasi saya saat ini** (atau isi koordinat manual dari Google Maps) → atur **radius** (mis. 100 m) → **Simpan**.

## Cara Kerja Pengecekan Radius

1. Browser mengambil koordinat pegawai (GPS).
2. Browser menghitung jarak ke kantor dan memberi pesan cepat bila di luar radius.
3. Koordinat dikirim ke fungsi database `clock_in` / `clock_out`, yang **menghitung ulang jarak di server** dan menolak jika di luar radius. Tabel `attendance` tidak bisa ditulis langsung dari browser.

## Batasan yang Perlu Diketahui

- **GPS palsu (fake GPS).** Koordinat berasal dari perangkat pegawai, sehingga aplikasi "lokasi palsu" tetap bisa mengelabui sistem. Pengecekan di server mencegah manipulasi lewat kode/browser, tetapi tidak bisa membuktikan bahwa GPS perangkat itu asli. Bila ini penting, pertimbangkan tambahan seperti foto selfie, atau absen lewat perangkat yang disediakan kantor.
- **Akurasi GPS** di dalam gedung bisa buruk. Atur radius dan batas akurasi yang realistis.
- Rekap admin dibatasi 1000 baris per tampilan; persempit rentang tanggal bila perlu.
- Batas bawaan paket gratis Supabase berlaku (proyek yang lama tidak aktif bisa dijeda).

## Pengembangan Berikutnya (ide)

Izin/cuti, laporan keterlambatan dengan jam kerja, foto selfie saat absen, tambah pegawai oleh admin, peran admin dari antarmuka.
