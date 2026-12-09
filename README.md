# Sistem Manajemen Absensi Pegawai

Aplikasi absensi berbasis web dengan **validasi lokasi GPS**: pegawai hanya bisa absen masuk/pulang bila berada dalam radius tertentu dari koordinat kantor.

- **Frontend:** HTML + CSS + JavaScript (tanpa build), dijalankan lewat **GitHub Pages**
- **Database & login:** **Supabase** (PostgreSQL + Auth), online
- **Pengecekan radius:** dilakukan di **server database** (bukan hanya di browser)

## Fitur

- Daftar / masuk pegawai (akun baru **menunggu persetujuan admin**, kecuali emailnya sudah didaftarkan admin)
- Absen masuk & pulang (wajib dalam radius kantor, akurasi GPS dibatasi)
- Riwayat absensi per bulan
- Admin: rekap per rentang tanggal + unduh CSV
- Admin: setujui pendaftar baru, aktif/nonaktifkan pegawai
- Admin: daftar **email resmi** pegawai (langsung aktif saat mendaftar)
- **Jam kerja** + deteksi terlambat dan pulang cepat (Senin–Kamis dan Jumat berbeda)
- **Izin / cuti / sakit / dinas luar** dengan persetujuan admin
- **Laporan kehadiran**: ringkasan per pegawai, rincian harian, unduh CSV
- **Hari libur** (tidak dihitung alpa)
- Admin: atur koordinat kantor, radius, batas akurasi GPS, zona waktu

## Struktur

```
index.html
css/style.css
js/app.js
js/config.js          <- isi URL & anon key Supabase
supabase/schema.sql      <- pemasangan BARU (sudah memuat semua fitur)
supabase/migrasi_v2.sql  <- khusus database lama: tambah jam kerja, izin, laporan, email resmi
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
1. Buka aplikasi, klik **Daftar**, daftarkan akun Anda. Akun baru berstatus *belum aktif*, jadi belum bisa masuk.
2. Di Supabase **SQL Editor**, jalankan (ganti emailnya):
   ```sql
   update public.profiles set role = 'admin', is_active = true
   where id = (select id from auth.users where email = 'EMAIL_ANDA@contoh.com');
   ```
3. Masuk ke aplikasi. Tab **Rekap, Pegawai, Kantor** akan muncul.

Cara yang sama dipakai bila suatu saat tidak ada admin sama sekali.

### 7. Atur lokasi kantor
Tab **Kantor** → berdiri di kantor lalu klik **Pakai lokasi saya saat ini** (atau isi koordinat manual dari Google Maps) → atur **radius** (mis. 100 m) → **Simpan**.

## Menyetujui Pegawai Baru

1. Pegawai membuka aplikasi, klik **Daftar**. Mereka melihat pesan *menunggu persetujuan admin*.
2. Admin membuka tab **Pegawai**. Label tab menunjukkan jumlah yang menunggu, mis. *Pegawai (2 menunggu)*.
3. Akun berstatus **Belum aktif** tampil paling atas. Klik **Setujui**.
4. Pegawai kini bisa masuk dan absen.

Untuk menutup akses pegawai yang sudah tidak bekerja, klik **Nonaktifkan**.

## Menambah Pegawai Lewat Email Resmi

Admin membuka tab **Pegawai**, kartu **Daftar email resmi pegawai**, lalu mengisi nama dan email → **Tambah pegawai**.

- Saat pegawai **mendaftar dengan email itu**, akunnya **langsung aktif** dan memakai nama dari daftar.
- Bila orangnya **sudah terlanjur mendaftar** (menunggu persetujuan), akunnya langsung diaktifkan saat emailnya ditambahkan.
- Email yang **tidak ada di daftar** tetap menunggu persetujuan manual.
- Menghapus email dari daftar **tidak menghapus** akun yang sudah ada. Gunakan **Nonaktifkan** untuk menutup akses.

## Jam Kerja, Terlambat, dan Hari Libur

Diatur di tab **Kantor**. Bawaan: masuk **08.00**, pulang **16.30** (Senin–Kamis) dan **17.00** (Jumat), toleransi **0 menit**.

- **Terlambat**: absen masuk melewati jam masuk ditambah toleransi. Menit terlambat dihitung dari jam masuk.
- **Pulang cepat**: absen pulang sebelum jam pulang hari itu (Jumat memakai jam pulang Jumat).
- **Alpa**: hari kerja (Senin–Jumat) yang sudah lewat tanpa absen dan tanpa izin yang disetujui. Hari ini yang belum absen tidak dihitung alpa.
- **Hari libur**: tambahkan di kartu **Hari libur** (tab Kantor). Hari libur nasional **tidak otomatis** ada; admin mengisinya sendiri agar tidak terhitung alpa. Sabtu dan Minggu otomatis libur.

## Izin / Cuti

Tab **Izin**. Jenis: **Cuti tahunan, Sakit, Izin, Dinas luar**. Pegawai memilih rentang tanggal dan boleh menambah keterangan (maksimal **60 karakter**).

1. Pegawai mengirim pengajuan → status **Menunggu**. Pegawai bisa **Batalkan** selama masih menunggu.
2. Admin melihat jumlah yang menunggu di label tab (mis. *Izin (2 menunggu)*), lalu menekan **Setujui** atau **Tolak**. Keputusan bisa diubah kembali oleh admin.
3. Hari yang disetujui tercatat sebagai Cuti/Sakit/Izin/Dinas di laporan, **bukan alpa**.

Aturan: tanggal mulai boleh sampai 14 hari ke belakang, maksimal 93 hari per pengajuan, dan tidak boleh bertumpuk dengan pengajuan lain yang masih menunggu atau disetujui. Belum ada jatah cuti tahunan.

## Laporan Kehadiran

Tab **Laporan** (admin): pilih rentang tanggal (maksimal 93 hari) dan pegawai.

- **Ringkasan per pegawai**: tepat waktu, terlambat, total menit terlambat, cuti, sakit, izin, dinas, alpa.
- **Rincian harian**, dengan filter *Hanya yang terlambat / alpa*.
- **Unduh CSV** (UTF-8, bisa dibuka di Excel).

Pegawai biasa melihat statusnya sendiri di tab **Riwayat**.

## Memperbarui dari Versi Sebelumnya

Untuk database yang **sudah berjalan** (jangan jalankan ulang `schema.sql`):

1. Supabase → **SQL Editor → New query** → tempel seluruh isi `supabase/migrasi_v2.sql` → **Run**. Aman dijalankan berulang dan tidak mengubah data lama.
2. Unggah file yang berubah ke GitHub: `index.html`, `css/style.css`, `js/app.js`, `README.md`, serta folder `supabase`.
3. **Jangan menimpa `js/config.js`**: file itu berisi URL dan kunci Supabase milik Anda.
4. Tunggu proses *pages build and deployment* hijau, lalu muat ulang aplikasi.

## Cara Kerja Pengecekan Radius

1. Browser mengambil koordinat pegawai (GPS).
2. Browser menghitung jarak ke kantor dan memberi pesan cepat bila di luar radius.
3. Koordinat dikirim ke fungsi database `clock_in` / `clock_out`, yang **menghitung ulang jarak di server** dan menolak jika di luar radius. Tabel `attendance` tidak bisa ditulis langsung dari browser.

## Batasan yang Perlu Diketahui

- **GPS palsu (fake GPS).** Koordinat berasal dari perangkat pegawai, sehingga aplikasi "lokasi palsu" tetap bisa mengelabui sistem. Pengecekan di server mencegah manipulasi lewat kode/browser, tetapi tidak bisa membuktikan bahwa GPS perangkat itu asli. Bila ini penting, pertimbangkan tambahan seperti foto selfie, atau absen lewat perangkat yang disediakan kantor.
- **Akurasi GPS** di dalam gedung bisa buruk. Atur radius dan batas akurasi yang realistis.
- Rekap admin dibatasi 1000 baris per tampilan; persempit rentang tanggal bila perlu.
- **Email resmi dan konfirmasi email.** Selama *Confirm email* di Supabase dimatikan, orang yang **menebak email pegawai** lalu mendaftar lebih dulu bisa mendapat akun aktif atas nama pegawai itu. Dampaknya terbatas karena absen tetap hanya sah di radius kantor, dan pegawai asli akan melihat "User already registered" sehingga ketahuan. Untuk menutupnya, nyalakan *Confirm email* (dan pakai SMTP sendiri bila pegawai banyak). Sistem sudah siap: akun resmi baru aktif setelah emailnya dikonfirmasi.
- Sistem belum memakai kalender hari libur nasional otomatis dan belum punya jatah cuti.
- Batas bawaan paket gratis Supabase berlaku (proyek yang lama tidak aktif bisa dijeda).

## Pengembangan Berikutnya (ide)

Izin/cuti, laporan keterlambatan dengan jam kerja, foto selfie saat absen, tambah pegawai oleh admin, peran admin dari antarmuka.
