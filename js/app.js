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
    if (isAdmin) updatePendingBadge();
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
    if (name === 'recap') initRecap();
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
    // Akun baru nonaktif sampai disetujui admin, jadi jangan langsung masuk.
    if (data.session) await sb.auth.signOut();
    toast('Pendaftaran berhasil. Akun Anda menunggu persetujuan admin sebelum bisa dipakai.', 'success');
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
    const { data, error } = await sb
      .from('attendance')
      .select('*')
      .eq('user_id', state.user.id)
      .gte('work_date', from)
      .lte('work_date', to)
      .order('work_date', { ascending: false });
    if (error) return toast('Gagal memuat riwayat: ' + error.message, 'error');
    $('#hist-body').innerHTML = data.length
      ? data
          .map(
            (r) =>
              `<tr><td>${esc(fmtDate(r.work_date))}</td><td>${fmtTime(r.check_in)}</td><td>${fmtTime(r.check_out)}</td><td>${fmtDist(r.check_in_distance_m)}</td></tr>`
          )
          .join('')
      : '<tr><td colspan="4" class="muted">Belum ada data.</td></tr>';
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
    updateMapLink();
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
      updated_at: new Date().toISOString(),
    };
    if (!payload.name || !isFinite(payload.latitude) || !isFinite(payload.longitude)) {
      return toast('Nama, latitude, dan longitude wajib diisi.', 'error');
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

  // ---------- Mulai ----------
  boot();
})();
