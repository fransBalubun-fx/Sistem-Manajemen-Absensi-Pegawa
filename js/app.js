(() => {
  'use strict';

  // ---------- Util ----------
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (v) =>
    String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let toastTimer;
  function toast(msg, type = 'info') {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'toast show ' + type;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 5000);
  }

  // Jarak dua koordinat (meter) - rumus haversine. Server memakai rumus yang sama.
  function distanceM(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const rad = (x) => (x * Math.PI) / 180;
    const dLat = rad(lat2 - lat1);
    const dLon = rad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  window.__distanceM = distanceM; // untuk pengujian

  function getPosition() {
    const msg = {
      1: 'Izin lokasi ditolak. Aktifkan izin lokasi untuk situs ini di pengaturan browser.',
      2: 'Lokasi tidak tersedia. Pastikan GPS/layanan lokasi aktif.',
      3: 'Waktu habis saat mengambil lokasi. Coba lagi di dekat jendela/tempat terbuka.',
    };
    const ask = (opts) =>
      new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition((p) => resolve(p.coords), reject, opts));

    return (async () => {
      if (!navigator.geolocation) throw new Error('Browser tidak mendukung GPS.');
      try {
        // Percobaan 1: GPS (akurasi tinggi)
        return await ask({ enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
      } catch (e) {
        if (e.code === 1) throw new Error(msg[1]);
        // Percobaan 2: lokasi dari jaringan Wi-Fi/seluler (untuk perangkat tanpa GPS, mis. tablet)
        try {
          return await ask({ enableHighAccuracy: false, timeout: 25000, maximumAge: 0 });
        } catch (e2) {
          throw new Error(msg[e2.code] || 'Gagal mengambil lokasi.');
        }
      }
    })();
  }

  // ---------- Konfigurasi & klien Supabase ----------
  const cfg = window.APP_CONFIG || {};
  if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY || cfg.SUPABASE_URL.includes('YOUR-') || cfg.SUPABASE_ANON_KEY.includes('YOUR-')) {
    $('#config-warning').classList.remove('hidden');
    return;
  }
  if (!window.supabase) {
    $('#config-warning').classList.remove('hidden');
    $('#config-warning').innerHTML = '<h2>Gagal memuat library</h2><p>Periksa koneksi internet lalu muat ulang halaman.</p>';
    return;
  }
  const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);

  const state = { user: null, profile: null, office: null };

  // ---------- Tanggal & waktu (mengikuti zona waktu kantor) ----------
  const tz = () => (state.office && state.office.timezone) || 'Asia/Jayapura';
  const todayStr = () => new Date().toLocaleDateString('en-CA', { timeZone: tz() }); // YYYY-MM-DD
  const fmtTime = (iso) =>
    iso ? new Date(iso).toLocaleTimeString('id-ID', { timeZone: tz(), hour: '2-digit', minute: '2-digit' }) : '-';
  const fmtDate = (ymd) =>
    new Date(ymd + 'T00:00:00').toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const fmtDist = (m) => (m == null ? '-' : Math.round(m) + ' m');
  const hm = (t) => String(t || '').slice(0, 5); // '08:00:00' -> '08:00'
  const fmtRange = (a, b) => (a === b ? fmtDate(a) : `${fmtDate(a)} – ${fmtDate(b)}`);

  const LEAVE_TYPES = { cuti: 'Cuti tahunan', sakit: 'Sakit', izin: 'Izin', dinas: 'Dinas luar' };
  const STATUS = {
    hadir: ['Tepat waktu', 'on'], terlambat: ['Terlambat', 'warn'], alpa: ['Alpa', 'off'], belum: ['Belum absen', 'mute'],
    cuti: ['Cuti', 'info'], sakit: ['Sakit', 'info'], izin: ['Izin', 'info'], dinas: ['Dinas luar', 'info'],
    pending: ['Menunggu', 'warn'], approved: ['Disetujui', 'on'], rejected: ['Ditolak', 'off'], cancelled: ['Dibatalkan', 'mute'],
  };
  const statusText = (k) => (STATUS[k] ? STATUS[k][0] : k);
  const pill = (k) => `<span class="pill ${STATUS[k] ? STATUS[k][1] : 'mute'}">${esc(statusText(k))}</span>`;

  // ---------- Tampilan ----------
  function showAuth() {
    $('#app-view').classList.add('hidden');
    $('#auth-view').classList.remove('hidden');
  }

  function showApp() {
    $('#auth-view').classList.add('hidden');
    $('#app-view').classList.remove('hidden');
    $('#who-name').textContent = state.profile.full_name;
    const isAdmin = state.profile.role === 'admin';
    $('#who-role').textContent = isAdmin ? 'Admin' : 'Pegawai';
    $$('.admin-only').forEach((el) => el.classList.toggle('hidden', !isAdmin));
    switchTab('today');
    if (isAdmin) { updatePendingBadge(); updateLeaveBadge(); }
  }

  // Tampilkan jumlah akun yang menunggu persetujuan pada tab "Pegawai"
  async function updatePendingBadge() {
    const btn = $('#tabs button[data-tab="employees"]');
    if (!btn) return;
    const { count, error } = await sb
      .from('profiles')
      .select('id', { count: 'exact', head: true })
      .eq('is_active', false);
    btn.textContent = !error && count > 0 ? `Pegawai (${count} menunggu)` : 'Pegawai';
  }

  function switchTab(name) {
    $$('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    $$('.tab').forEach((s) => s.classList.toggle('hidden', s.id !== 'tab-' + name));
    if (name === 'today') renderToday();
    if (name === 'history') loadHistory();
    if (name === 'leave') initLeave();
    if (name === 'recap') initRecap();
    if (name === 'report') initReport();
    if (name === 'employees') loadEmployees();
    if (name === 'settings') fillOfficeForm();
  }

  // ---------- Auth ----------
  async function boot() {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return showAuth();
    state.user = session.user;

    const { data: profile, error } = await sb.from('profiles').select('*').eq('id', state.user.id).single();
    if (error || !profile) {
      toast('Profil tidak ditemukan. Hubungi admin.', 'error');
      await sb.auth.signOut();
      return showAuth();
    }
    if (!profile.is_active) {
      toast('Akun Anda belum aktif. Tunggu persetujuan admin, atau hubungi admin jika akun dinonaktifkan.', 'error');
      await sb.auth.signOut();
      return showAuth();
    }
    state.profile = profile;
    await loadOffice();
    showApp();
  }

  async function loadOffice() {
    const { data, error } = await sb.from('office_settings').select('*').eq('id', 1).single();
    if (error) {
      toast('Gagal memuat pengaturan kantor: ' + error.message, 'error');
      state.office = { name: 'Kantor', latitude: null, longitude: null, radius_m: 100, max_accuracy_m: 100, timezone: 'Asia/Jayapura' };
      return;
    }
    state.office = data;
  }

  $('#seg-login').onclick = () => {
    $('#seg-login').classList.add('active');
    $('#seg-register').classList.remove('active');
    $('#login-form').classList.remove('hidden');
    $('#register-form').classList.add('hidden');
  };
  $('#seg-register').onclick = () => {
    $('#seg-register').classList.add('active');
    $('#seg-login').classList.remove('active');
    $('#register-form').classList.remove('hidden');
    $('#login-form').classList.add('hidden');
  };

  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.submitter;
    btn.disabled = true;
    const { error } = await sb.auth.signInWithPassword({
      email: $('#login-email').value.trim(),
      password: $('#login-password').value,
    });
    btn.disabled = false;
    if (error) return toast('Gagal masuk: ' + error.message, 'error');
    $('#login-password').value = '';
    boot();
  });

  $('#register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.submitter;
    btn.disabled = true;
    const { data, error } = await sb.auth.signUp({
      email: $('#reg-email').value.trim(),
      password: $('#reg-password').value,
      options: { data: { full_name: $('#reg-name').value.trim() } },
    });
    btn.disabled = false;
    if (error) return toast('Gagal mendaftar: ' + error.message, 'error');
    $('#reg-password').value = '';
    if (data.session) {
      // Email yang didaftarkan admin langsung aktif; selain itu menunggu persetujuan.
      const { data: prof } = await sb.from('profiles').select('is_active').eq('id', data.user.id).maybeSingle();
      if (prof && prof.is_active) {
        toast('Pendaftaran berhasil. Selamat datang!', 'success');
        return boot();
      }
      await sb.auth.signOut();
      toast('Pendaftaran berhasil. Akun Anda menunggu persetujuan admin sebelum bisa dipakai.', 'success');
    } else {
      toast('Pendaftaran berhasil. Konfirmasi email Anda bila diminta, lalu masuk. Email yang belum terdaftar resmi menunggu persetujuan admin.', 'success');
    }
    $('#seg-login').click();
  });

  $('#logout-btn').onclick = async () => {
    await sb.auth.signOut();
    state.user = state.profile = null;
    showAuth();
  };

  sb.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT') setTimeout(showAuth, 0);
  });

  $$('#tabs button').forEach((b) => (b.onclick = () => switchTab(b.dataset.tab)));

  // ---------- Absen ----------
  let todayRow = null;

  async function renderToday() {
    const o = state.office;
    $('#today-date').textContent = fmtDate(todayStr());
    $('#office-info').textContent =
      o.latitude == null
        ? 'Lokasi kantor belum diatur oleh admin.'
        : `${o.name} · absen hanya bisa dalam radius ${o.radius_m} m dari kantor`;

    const { data, error } = await sb
      .from('attendance')
      .select('*')
      .eq('user_id', state.user.id)
      .eq('work_date', todayStr())
      .maybeSingle();
    if (error) toast('Gagal memuat absensi: ' + error.message, 'error');
    todayRow = data || null;

    $('#t-in').textContent = fmtTime(todayRow && todayRow.check_in);
    $('#t-out').textContent = fmtTime(todayRow && todayRow.check_out);

    const noOffice = o.latitude == null;
    $('#btn-in').disabled = noOffice || !!todayRow;
    $('#btn-out').disabled = noOffice || !todayRow || !!todayRow.check_out;
    $('#btn-check').disabled = noOffice;
  }

  function showLocBox(cls, html) {
    const box = $('#loc-box');
    box.className = 'locbox ' + cls;
    box.innerHTML = html;
  }

  function describeLocation(c, d) {
    const o = state.office;
    const inside = d <= o.radius_m;
    const acc = Math.round(c.accuracy);
    return {
      inside,
      html:
        `${inside ? '✔ Dalam radius kantor.' : '✖ Di luar radius kantor.'}<br>` +
        `Jarak ke kantor: <strong>${Math.round(d)} m</strong> (batas ${o.radius_m} m)<br>` +
        `Akurasi GPS: ± ${acc} m`,
    };
  }

  let busy = false;
  function setBusy(v) {
    busy = v;
    if (v) {
      $('#btn-in').disabled = $('#btn-out').disabled = $('#btn-check').disabled = true;
    } else {
      renderToday();
    }
  }

  $('#btn-check').onclick = async () => {
    if (busy) return;
    setBusy(true);
    showLocBox('info', 'Mengambil lokasi…');
    try {
      const c = await getPosition();
      const d = distanceM(c.latitude, c.longitude, state.office.latitude, state.office.longitude);
      const r = describeLocation(c, d);
      showLocBox(r.inside ? 'ok' : 'bad', r.html);
    } catch (e) {
      showLocBox('bad', esc(e.message));
    } finally {
      setBusy(false);
    }
  };

  async function doClock(kind) {
    if (busy) return;
    const o = state.office;
    setBusy(true);
    showLocBox('info', 'Mengambil lokasi…');
    try {
      const c = await getPosition();
      const d = distanceM(c.latitude, c.longitude, o.latitude, o.longitude);
      const r = describeLocation(c, d);
      showLocBox(r.inside ? 'ok' : 'bad', r.html);

      if (c.accuracy > o.max_accuracy_m) {
        throw new Error(`Akurasi GPS terlalu rendah (± ${Math.round(c.accuracy)} m, maksimal ${o.max_accuracy_m} m). Coba lagi di tempat terbuka.`);
      }
      if (!r.inside) {
        throw new Error(`Anda berada ${Math.round(d)} m dari kantor. Absen hanya bisa dalam radius ${o.radius_m} m.`);
      }

      // Server mengecek ulang radius; ini yang menentukan.
      const { error } = await sb.rpc(kind === 'in' ? 'clock_in' : 'clock_out', {
        p_lat: c.latitude,
        p_lng: c.longitude,
        p_accuracy: c.accuracy,
      });
      if (error) throw new Error(error.message);
      toast(kind === 'in' ? 'Absen masuk berhasil.' : 'Absen pulang berhasil.', 'success');
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  }
  $('#btn-in').onclick = () => doClock('in');
  $('#btn-out').onclick = () => doClock('out');

  // ---------- Riwayat ----------
  const monthRange = (ym) => {
    const [y, m] = ym.split('-').map(Number);
    const last = new Date(y, m, 0).getDate();
    return [`${ym}-01`, `${ym}-${String(last).padStart(2, '0')}`];
  };

  async function loadHistory() {
    const input = $('#hist-month');
    if (!input.value) input.value = todayStr().slice(0, 7);
    const [from, to] = monthRange(input.value);
    // p_user selalu diisi agar admin pun hanya melihat dirinya sendiri di sini.
    const { data, error } = await sb.rpc('report_attendance', { p_from: from, p_to: to, p_user: state.user.id });
    if (error) return toast('Gagal memuat riwayat: ' + error.message, 'error');
    $('#hist-body').innerHTML = data.length
      ? data
          .map((r) => {
            const early = r.r_early_min > 0 ? ` <span class="muted">(cepat ${r.r_early_min} mnt)</span>` : '';
            const late = r.r_status === 'terlambat' ? r.r_late_min + ' mnt' : '-';
            return `<tr><td>${esc(fmtDate(r.r_day))}</td><td>${pill(r.r_status)}</td><td>${fmtTime(r.r_check_in)}</td><td>${fmtTime(r.r_check_out)}${early}</td><td>${late}</td></tr>`;
          })
          .join('')
      : '<tr><td colspan="5" class="muted">Belum ada data.</td></tr>';
  }
  $('#hist-month').addEventListener('change', loadHistory);

  // ---------- Rekap (admin) ----------
  let recapRows = [];

  function initRecap() {
    if (!$('#rec-from').value) {
      const ym = todayStr().slice(0, 7);
      [$('#rec-from').value, $('#rec-to').value] = monthRange(ym);
      loadRecap();
    }
  }

  async function loadRecap() {
    const from = $('#rec-from').value;
    const to = $('#rec-to').value;
    if (!from || !to || from > to) return toast('Rentang tanggal tidak valid.', 'error');
    const { data, error } = await sb
      .from('attendance')
      .select('*, profiles(full_name)')
      .gte('work_date', from)
      .lte('work_date', to)
      .order('work_date', { ascending: false })
      .limit(1000);
    if (error) return toast('Gagal memuat rekap: ' + error.message, 'error');
    recapRows = data;
    $('#rec-count').textContent =
      data.length + ' data' + (data.length >= 1000 ? ' (dibatasi 1000 baris; persempit rentang tanggal)' : '');
    $('#rec-body').innerHTML = data.length
      ? data
          .map(
            (r) =>
              `<tr><td>${esc(r.profiles ? r.profiles.full_name : '-')}</td><td>${esc(fmtDate(r.work_date))}</td><td>${fmtTime(r.check_in)}</td><td>${fmtTime(r.check_out)}</td><td>${fmtDist(r.check_in_distance_m)}</td></tr>`
          )
          .join('')
      : '<tr><td colspan="5" class="muted">Tidak ada data.</td></tr>';
  }
  $('#rec-load').onclick = loadRecap;

  // Cegah "CSV injection": sel yang diawali = + - @ diberi tanda kutip.
  function csvCell(v) {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  $('#rec-csv').onclick = () => {
    if (!recapRows.length) return toast('Tidak ada data untuk diunduh.', 'error');
    const head = ['Nama', 'Tanggal', 'Masuk', 'Pulang', 'Jarak masuk (m)', 'Jarak pulang (m)'];
    const lines = [head.map(csvCell).join(',')];
    for (const r of recapRows) {
      lines.push(
        [
          r.profiles ? r.profiles.full_name : '',
          r.work_date,
          fmtTime(r.check_in),
          fmtTime(r.check_out),
          r.check_in_distance_m == null ? '' : Math.round(r.check_in_distance_m),
          r.check_out_distance_m == null ? '' : Math.round(r.check_out_distance_m),
        ]
          .map(csvCell)
          .join(',')
      );
    }
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `rekap-absensi_${$('#rec-from').value}_${$('#rec-to').value}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  // ---------- Pegawai (admin) ----------
  async function loadEmployees() {
    // Akun yang belum aktif (menunggu persetujuan) ditampilkan paling atas.
    const { data, error } = await sb
      .from('profiles')
      .select('*')
      .order('is_active', { ascending: true })
      .order('created_at', { ascending: false });
    if (error) return toast('Gagal memuat pegawai: ' + error.message, 'error');
    $('#emp-body').innerHTML = data
      .map((p) => {
        const self = p.id === state.user.id;
        const joined = new Date(p.created_at).toLocaleDateString('id-ID', { timeZone: tz(), day: 'numeric', month: 'short', year: 'numeric' });
        return (
          `<tr><td>${esc(p.full_name)}</td>` +
          `<td>${p.role === 'admin' ? 'Admin' : 'Pegawai'}</td>` +
          `<td>${esc(joined)}</td>` +
          `<td><span class="pill ${p.is_active ? 'on' : 'off'}">${p.is_active ? 'Aktif' : 'Belum aktif'}</span></td>` +
          `<td>${self ? '' : `<button type="button" class="${p.is_active ? 'ghost' : 'primary'}" data-toggle="${esc(p.id)}" data-active="${p.is_active}">${p.is_active ? 'Nonaktifkan' : 'Setujui'}</button>`}</td></tr>`
        );
      })
      .join('');
    updatePendingBadge();
    loadAllowed();
  }

  $('#emp-body').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-toggle]');
    if (!btn) return;
    btn.disabled = true;
    const makeActive = btn.dataset.active !== 'true';
    const { data, error } = await sb
      .from('profiles')
      .update({ is_active: makeActive })
      .eq('id', btn.dataset.toggle)
      .select();
    if (error || !data || !data.length) {
      toast('Gagal mengubah status' + (error ? ': ' + error.message : '.'), 'error');
    } else {
      toast('Status pegawai diperbarui.', 'success');
    }
    loadEmployees();
  });

  // ---------- Pengaturan kantor (admin) ----------
  function updateMapLink() {
    const lat = $('#of-lat').value;
    const lng = $('#of-lng').value;
    const p = $('#of-map');
    p.textContent = '';
    if (lat !== '' && lng !== '' && isFinite(lat) && isFinite(lng)) {
      const a = document.createElement('a');
      a.href = `https://www.google.com/maps?q=${encodeURIComponent(lat)},${encodeURIComponent(lng)}`;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = 'Lihat titik ini di Google Maps';
      p.appendChild(a);
    }
  }

  function fillOfficeForm() {
    const o = state.office;
    $('#of-name').value = o.name;
    $('#of-lat').value = o.latitude ?? '';
    $('#of-lng').value = o.longitude ?? '';
    $('#of-radius').value = o.radius_m;
    $('#of-acc').value = o.max_accuracy_m;
    $('#of-tz').value = o.timezone;
    $('#of-start').value = hm(o.work_start);
    $('#of-end').value = hm(o.work_end);
    $('#of-endfri').value = hm(o.work_end_friday);
    $('#of-tol').value = o.late_tolerance_min ?? 0;
    updateMapLink();
    loadHolidays();
  }
  $('#of-lat').addEventListener('input', updateMapLink);
  $('#of-lng').addEventListener('input', updateMapLink);

  $('#of-here').onclick = async () => {
    const btn = $('#of-here');
    btn.disabled = true;
    try {
      const c = await getPosition();
      $('#of-lat').value = c.latitude.toFixed(6);
      $('#of-lng').value = c.longitude.toFixed(6);
      updateMapLink();
      toast(`Lokasi terisi (akurasi ± ${Math.round(c.accuracy)} m). Jangan lupa klik Simpan.`, 'success');
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      btn.disabled = false;
    }
  };

  $('#office-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      name: $('#of-name').value.trim(),
      latitude: parseFloat($('#of-lat').value),
      longitude: parseFloat($('#of-lng').value),
      radius_m: parseInt($('#of-radius').value, 10),
      max_accuracy_m: parseInt($('#of-acc').value, 10),
      timezone: $('#of-tz').value,
      work_start: $('#of-start').value,
      work_end: $('#of-end').value,
      work_end_friday: $('#of-endfri').value,
      late_tolerance_min: parseInt($('#of-tol').value, 10),
      updated_at: new Date().toISOString(),
    };
    if (!payload.name || !isFinite(payload.latitude) || !isFinite(payload.longitude)) {
      return toast('Nama, latitude, dan longitude wajib diisi.', 'error');
    }
    if (!payload.work_start || !payload.work_end || !payload.work_end_friday || !isFinite(payload.late_tolerance_min)) {
      return toast('Jam kerja dan toleransi wajib diisi.', 'error');
    }
    if (payload.work_start >= payload.work_end || payload.work_start >= payload.work_end_friday) {
      return toast('Jam pulang harus lebih akhir dari jam masuk.', 'error');
    }
    const btn = e.submitter;
    btn.disabled = true;
    const { data, error } = await sb.from('office_settings').update(payload).eq('id', 1).select();
    btn.disabled = false;
    if (error) return toast('Gagal menyimpan: ' + error.message, 'error');
    if (!data || !data.length) return toast('Tidak ada izin untuk mengubah pengaturan (hanya admin).', 'error');
    state.office = data[0];
    toast('Pengaturan kantor disimpan.', 'success');
  });

  // ---------- Izin / cuti ----------
  async function updateLeaveBadge() {
    if (!state.profile || state.profile.role !== 'admin') return;
    const btn = $('#tabs button[data-tab="leave"]');
    const { count, error } = await sb.from('leave_requests').select('id', { count: 'exact', head: true }).eq('status', 'pending');
    btn.textContent = !error && count > 0 ? `Izin (${count} menunggu)` : 'Izin';
  }

  function initLeave() {
    const t = todayStr();
    if (!$('#lv-start').value) {
      $('#lv-start').value = t;
      $('#lv-end').value = t;
    }
    loadMyLeaves();
    if (state.profile.role === 'admin') loadAdminLeaves();
  }

  $('#lv-note').addEventListener('input', () => {
    $('#lv-count').textContent = `${$('#lv-note').value.length} / 60`;
  });
  $('#lv-start').addEventListener('change', () => {
    if ($('#lv-end').value < $('#lv-start').value) $('#lv-end').value = $('#lv-start').value;
  });

  $('#leave-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const start = $('#lv-start').value;
    const end = $('#lv-end').value;
    if (!start || !end || end < start) return toast('Rentang tanggal tidak valid.', 'error');
    const btn = e.submitter;
    btn.disabled = true;
    const { error } = await sb.rpc('request_leave', {
      p_type: $('#lv-type').value,
      p_start: start,
      p_end: end,
      p_note: $('#lv-note').value.trim(),
    });
    btn.disabled = false;
    if (error) return toast(error.message, 'error');
    toast('Pengajuan terkirim. Menunggu persetujuan admin.', 'success');
    $('#lv-note').value = '';
    $('#lv-count').textContent = '0 / 60';
    loadMyLeaves();
    if (state.profile.role === 'admin') { loadAdminLeaves(); updateLeaveBadge(); }
  });

  async function loadMyLeaves() {
    const { data, error } = await sb
      .from('leave_requests')
      .select('*')
      .eq('user_id', state.user.id)
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) return toast('Gagal memuat pengajuan: ' + error.message, 'error');
    $('#lv-mine-body').innerHTML = data.length
      ? data
          .map(
            (r) =>
              `<tr><td>${esc(LEAVE_TYPES[r.leave_type] || r.leave_type)}</td><td>${esc(fmtRange(r.start_date, r.end_date))}</td>` +
              `<td class="wrap">${esc(r.note) || '<span class="muted">-</span>'}</td><td>${pill(r.status)}</td>` +
              `<td>${r.status === 'pending' ? `<button type="button" class="danger" data-cancel="${esc(r.id)}">Batalkan</button>` : ''}</td></tr>`
          )
          .join('')
      : '<tr><td colspan="5" class="muted">Belum ada pengajuan.</td></tr>';
  }

  $('#lv-mine-body').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-cancel]');
    if (!btn) return;
    btn.disabled = true;
    const { error } = await sb.rpc('cancel_leave', { p_id: Number(btn.dataset.cancel) });
    if (error) toast(error.message, 'error');
    else toast('Pengajuan dibatalkan.', 'success');
    loadMyLeaves();
    if (state.profile.role === 'admin') { loadAdminLeaves(); updateLeaveBadge(); }
  });

  async function loadAdminLeaves() {
    let q = sb
      .from('leave_requests')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100);
    const f = $('#lv-filter').value;
    if (f !== 'all') q = q.eq('status', f);
    const { data, error } = await q;
    if (error) return toast('Gagal memuat persetujuan: ' + error.message, 'error');
    // Nama pemohon diambil terpisah (tanpa gabungan tabel) agar tidak bergantung pada sintaks relasi.
    const ids = [...new Set(data.map((r) => r.user_id))];
    const names = {};
    if (ids.length) {
      const { data: ps } = await sb.from('profiles').select('id, full_name').in('id', ids);
      (ps || []).forEach((p) => (names[p.id] = p.full_name));
    }
    $('#lv-admin-body').innerHTML = data.length
      ? data
          .map((r) => {
            const btns = [];
            if (r.status === 'pending' || r.status === 'rejected')
              btns.push(`<button type="button" class="primary" data-decide="approved" data-id="${esc(r.id)}">Setujui</button>`);
            if (r.status === 'pending' || r.status === 'approved')
              btns.push(`<button type="button" class="danger" data-decide="rejected" data-id="${esc(r.id)}">Tolak</button>`);
            return (
              `<tr><td>${esc(names[r.user_id] || '-')}</td><td>${esc(LEAVE_TYPES[r.leave_type] || r.leave_type)}</td>` +
              `<td>${esc(fmtRange(r.start_date, r.end_date))}</td><td class="wrap">${esc(r.note) || '<span class="muted">-</span>'}</td>` +
              `<td>${pill(r.status)}</td><td>${btns.join('')}</td></tr>`
            );
          })
          .join('')
      : '<tr><td colspan="6" class="muted">Tidak ada pengajuan.</td></tr>';
  }
  $('#lv-filter').addEventListener('change', loadAdminLeaves);

  $('#lv-admin-body').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-decide]');
    if (!btn) return;
    btn.disabled = true;
    const { error } = await sb.rpc('decide_leave', { p_id: Number(btn.dataset.id), p_status: btn.dataset.decide });
    if (error) toast(error.message, 'error');
    else toast(btn.dataset.decide === 'approved' ? 'Pengajuan disetujui.' : 'Pengajuan ditolak.', 'success');
    loadAdminLeaves();
    updateLeaveBadge();
  });

  // ---------- Laporan kehadiran (admin) ----------
  let reportRows = [];

  async function fillReportUsers() {
    const sel = $('#rp-user');
    const keep = sel.value;
    const { data } = await sb.from('profiles').select('id, full_name').eq('is_active', true).order('full_name');
    sel.innerHTML =
      '<option value="">Semua pegawai</option>' +
      (data || []).map((p) => `<option value="${esc(p.id)}">${esc(p.full_name)}</option>`).join('');
    sel.value = keep;
  }

  function initReport() {
    const o = state.office;
    $('#rp-hours').textContent =
      `Jam kerja: masuk ${hm(o.work_start)}, pulang ${hm(o.work_end)} (Jumat ${hm(o.work_end_friday)}), ` +
      `toleransi ${o.late_tolerance_min ?? 0} menit. Akhir pekan dan hari libur tidak dihitung.`;
    if (!$('#rp-from').value) {
      [$('#rp-from').value, $('#rp-to').value] = monthRange(todayStr().slice(0, 7));
    }
    fillReportUsers().then(loadReport);
  }

  async function loadReport() {
    const from = $('#rp-from').value;
    const to = $('#rp-to').value;
    if (!from || !to || from > to) return toast('Rentang tanggal tidak valid.', 'error');
    if ((new Date(to) - new Date(from)) / 86400000 > 92) return toast('Rentang maksimal 93 hari.', 'error');
    const uid = $('#rp-user').value || null;

    // Ambil per halaman 1000 baris agar tidak terpotong batas bawaan server.
    let rows = [];
    for (let page = 0; page < 10; page++) {
      const { data, error } = await sb
        .rpc('report_attendance', { p_from: from, p_to: to, p_user: uid })
        .range(page * 1000, page * 1000 + 999);
      if (error) return toast('Gagal memuat laporan: ' + error.message, 'error');
      rows = rows.concat(data);
      if (data.length < 1000) break;
    }
    reportRows = rows;
    $('#rp-note').textContent = rows.length + ' baris. Hari ini yang belum absen belum dihitung alpa.';
    renderReport();
  }

  function renderReport() {
    // Ringkasan per pegawai
    const sum = new Map();
    for (const r of reportRows) {
      const s = sum.get(r.r_user_id) || { name: r.r_name, hadir: 0, terlambat: 0, menit: 0, cuti: 0, sakit: 0, izin: 0, dinas: 0, alpa: 0 };
      if (r.r_status === 'hadir') s.hadir++;
      else if (r.r_status === 'terlambat') { s.terlambat++; s.menit += r.r_late_min || 0; }
      else if (s[r.r_status] !== undefined) s[r.r_status]++;
      sum.set(r.r_user_id, s);
    }
    const list = [...sum.values()].sort((a, b) => a.name.localeCompare(b.name, 'id'));
    $('#rp-sum-body').innerHTML = list.length
      ? list
          .map(
            (s) =>
              `<tr><td>${esc(s.name)}</td><td>${s.hadir}</td><td>${s.terlambat}</td><td>${s.menit}</td>` +
              `<td>${s.cuti}</td><td>${s.sakit}</td><td>${s.izin}</td><td>${s.dinas}</td><td>${s.alpa}</td></tr>`
          )
          .join('')
      : '<tr><td colspan="9" class="muted">Tidak ada data.</td></tr>';

    // Rincian harian
    const onlyIssue = $('#rp-issue').checked;
    const rows = onlyIssue ? reportRows.filter((r) => r.r_status === 'terlambat' || r.r_status === 'alpa') : reportRows;
    $('#rp-body').innerHTML = rows.length
      ? rows
          .map(
            (r) =>
              `<tr><td>${esc(r.r_name)}</td><td>${esc(fmtDate(r.r_day))}</td><td>${pill(r.r_status)}</td>` +
              `<td>${fmtTime(r.r_check_in)}</td><td>${fmtTime(r.r_check_out)}</td>` +
              `<td>${r.r_status === 'terlambat' ? r.r_late_min : '-'}</td><td>${r.r_early_min > 0 ? r.r_early_min : '-'}</td></tr>`
          )
          .join('')
      : '<tr><td colspan="7" class="muted">Tidak ada data.</td></tr>';
  }

  $('#rp-load').onclick = loadReport;
  $('#rp-issue').addEventListener('change', renderReport);

  $('#rp-csv').onclick = () => {
    if (!reportRows.length) return toast('Tidak ada data untuk diunduh.', 'error');
    const head = ['Nama', 'Tanggal', 'Status', 'Masuk', 'Pulang', 'Terlambat (menit)', 'Pulang cepat (menit)', 'Jenis izin'];
    const lines = [head.map(csvCell).join(',')];
    for (const r of reportRows) {
      lines.push(
        [
          r.r_name,
          r.r_day,
          statusText(r.r_status),
          fmtTime(r.r_check_in),
          fmtTime(r.r_check_out),
          r.r_status === 'terlambat' ? r.r_late_min : '',
          r.r_early_min > 0 ? r.r_early_min : '',
          r.r_leave_type ? LEAVE_TYPES[r.r_leave_type] || r.r_leave_type : '',
        ]
          .map(csvCell)
          .join(',')
      );
    }
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `laporan-kehadiran_${$('#rp-from').value}_${$('#rp-to').value}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  // ---------- Email resmi pegawai (admin) ----------
  async function loadAllowed() {
    const { data, error } = await sb.rpc('list_allowed_emails');
    if (error) return toast('Gagal memuat daftar email resmi: ' + error.message, 'error');
    $('#al-body').innerHTML = data.length
      ? data
          .map((r) => {
            const st = !r.a_registered
              ? '<span class="pill mute">Belum mendaftar</span>'
              : r.a_active
              ? '<span class="pill on">Aktif</span>'
              : '<span class="pill warn">Terdaftar, belum aktif</span>';
            return (
              `<tr><td>${esc(r.a_name)}</td><td>${esc(r.a_email)}</td><td>${st}</td>` +
              `<td><button type="button" class="danger" data-remove="${esc(r.a_email)}">Hapus</button></td></tr>`
            );
          })
          .join('')
      : '<tr><td colspan="4" class="muted">Belum ada email resmi.</td></tr>';
  }

  $('#allowed-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.submitter;
    btn.disabled = true;
    const { data, error } = await sb.rpc('add_allowed_email', {
      p_email: $('#al-email').value.trim(),
      p_name: $('#al-name').value.trim(),
    });
    btn.disabled = false;
    if (error) return toast(error.message, 'error');
    toast(
      data
        ? 'Pegawai ditambahkan. Akunnya yang sudah mendaftar langsung diaktifkan.'
        : 'Pegawai ditambahkan. Saat mendaftar dengan email ini, akunnya langsung aktif.',
      'success'
    );
    $('#allowed-form').reset();
    loadEmployees();
  });

  $('#al-body').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-remove]');
    if (!btn) return;
    if (!confirm('Hapus email ini dari daftar resmi? Akun yang sudah mendaftar tidak ikut terhapus.')) return;
    btn.disabled = true;
    const { data, error } = await sb.from('allowed_emails').delete().eq('email', btn.dataset.remove).select();
    if (error || !data || !data.length) toast('Gagal menghapus' + (error ? ': ' + error.message : '.'), 'error');
    else toast('Email dihapus dari daftar resmi.', 'success');
    loadAllowed();
  });

  // ---------- Hari libur (admin) ----------
  async function loadHolidays() {
    const { data, error } = await sb
      .from('holidays')
      .select('*')
      .gte('day', todayStr().slice(0, 4) + '-01-01')
      .order('day', { ascending: false })
      .limit(200);
    if (error) return toast('Gagal memuat hari libur: ' + error.message, 'error');
    $('#hd-body').innerHTML = data.length
      ? data
          .map(
            (h) =>
              `<tr><td>${esc(fmtDate(h.day))}</td><td class="wrap">${esc(h.name)}</td>` +
              `<td><button type="button" class="danger" data-day="${esc(h.day)}">Hapus</button></td></tr>`
          )
          .join('')
      : '<tr><td colspan="3" class="muted">Belum ada hari libur tahun ini.</td></tr>';
  }

  $('#holiday-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.submitter;
    btn.disabled = true;
    const { error } = await sb.from('holidays').insert({ day: $('#hd-day').value, name: $('#hd-name').value.trim() });
    btn.disabled = false;
    if (error) return toast(error.code === '23505' ? 'Tanggal itu sudah ada di daftar libur.' : 'Gagal menambah: ' + error.message, 'error');
    toast('Hari libur ditambahkan.', 'success');
    $('#holiday-form').reset();
    loadHolidays();
  });

  $('#hd-body').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-day]');
    if (!btn) return;
    btn.disabled = true;
    const { data, error } = await sb.from('holidays').delete().eq('day', btn.dataset.day).select();
    if (error || !data || !data.length) toast('Gagal menghapus' + (error ? ': ' + error.message : '.'), 'error');
    else toast('Hari libur dihapus.', 'success');
    loadHolidays();
  });

  // ---------- Mulai ----------
  boot();
})();
