-- ============================================================
-- Sistem Manajemen Absensi Pegawai - Skema Supabase
-- Jalankan seluruh isi file ini di: Supabase > SQL Editor > New query > Run
-- ============================================================

-- ---------- TABEL ----------

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  role text not null default 'employee' check (role in ('admin', 'employee')),
  is_active boolean not null default false,   -- akun baru menunggu persetujuan admin
  created_at timestamptz not null default now()
);

create table if not exists public.office_settings (
  id int primary key default 1 check (id = 1),          -- hanya boleh 1 baris
  name text not null default 'Kantor',
  latitude double precision check (latitude between -90 and 90),
  longitude double precision check (longitude between -180 and 180),
  radius_m int not null default 100 check (radius_m between 10 and 5000),
  max_accuracy_m int not null default 100 check (max_accuracy_m between 10 and 1000),
  timezone text not null default 'Asia/Jayapura'
    check (timezone in ('Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura')),
  updated_at timestamptz not null default now()
);

insert into public.office_settings (id) values (1) on conflict (id) do nothing;

create table if not exists public.attendance (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  work_date date not null,
  check_in timestamptz not null default now(),
  check_in_lat double precision not null,
  check_in_lng double precision not null,
  check_in_distance_m double precision not null,
  check_in_accuracy_m double precision,
  check_out timestamptz,
  check_out_lat double precision,
  check_out_lng double precision,
  check_out_distance_m double precision,
  check_out_accuracy_m double precision,
  unique (user_id, work_date)
);

create index if not exists attendance_work_date_idx on public.attendance (work_date);

-- ---------- FUNGSI BANTU ----------

-- Jarak dua titik koordinat dalam meter (rumus haversine)
create or replace function public.haversine_m(
  lat1 double precision, lon1 double precision,
  lat2 double precision, lon2 double precision
) returns double precision
language sql immutable as $$
  select 2 * 6371000 * asin(least(1, sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2) +
    cos(radians(lat1)) * cos(radians(lat2)) *
    power(sin(radians(lon2 - lon1) / 2), 2)
  )));
$$;

create or replace function public.is_admin()
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin' and is_active
  );
$$;

-- Buat profil otomatis saat ada pegawai mendaftar
create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, full_name, is_active)
  values (new.id, coalesce(nullif(trim(new.raw_user_meta_data->>'full_name'), ''), new.email), false);
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- ABSEN (CEK RADIUS DI SERVER) ----------

create or replace function public.clock_in(
  p_lat double precision,
  p_lng double precision,
  p_accuracy double precision default null
) returns public.attendance
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_profile public.profiles;
  v_office public.office_settings;
  v_dist double precision;
  v_today date;
  v_row public.attendance;
begin
  if v_user is null then raise exception 'Anda belum login.'; end if;

  select * into v_profile from public.profiles where id = v_user;
  if not found or not v_profile.is_active then
    raise exception 'Akun tidak aktif.';
  end if;

  select * into v_office from public.office_settings where id = 1;
  if v_office.latitude is null or v_office.longitude is null then
    raise exception 'Lokasi kantor belum diatur oleh admin.';
  end if;

  if p_lat is null or p_lng is null
     or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    raise exception 'Koordinat tidak valid.';
  end if;

  if p_accuracy is not null and p_accuracy > v_office.max_accuracy_m then
    raise exception 'Akurasi GPS terlalu rendah (± % m, maksimal % m). Coba lagi di tempat terbuka.',
      round(p_accuracy), v_office.max_accuracy_m;
  end if;

  v_dist := public.haversine_m(p_lat, p_lng, v_office.latitude, v_office.longitude);
  if v_dist > v_office.radius_m then
    raise exception 'Anda berada % m dari kantor. Absen hanya bisa dalam radius % m.',
      round(v_dist), v_office.radius_m;
  end if;

  v_today := (now() at time zone v_office.timezone)::date;

  if exists (select 1 from public.attendance where user_id = v_user and work_date = v_today) then
    raise exception 'Anda sudah absen masuk hari ini.';
  end if;

  insert into public.attendance
    (user_id, work_date, check_in_lat, check_in_lng, check_in_distance_m, check_in_accuracy_m)
  values
    (v_user, v_today, p_lat, p_lng, v_dist, p_accuracy)
  returning * into v_row;

  return v_row;
end;
$$;

create or replace function public.clock_out(
  p_lat double precision,
  p_lng double precision,
  p_accuracy double precision default null
) returns public.attendance
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := auth.uid();
  v_profile public.profiles;
  v_office public.office_settings;
  v_dist double precision;
  v_today date;
  v_existing public.attendance;
  v_row public.attendance;
begin
  if v_user is null then raise exception 'Anda belum login.'; end if;

  select * into v_profile from public.profiles where id = v_user;
  if not found or not v_profile.is_active then
    raise exception 'Akun tidak aktif.';
  end if;

  select * into v_office from public.office_settings where id = 1;
  if v_office.latitude is null or v_office.longitude is null then
    raise exception 'Lokasi kantor belum diatur oleh admin.';
  end if;

  if p_lat is null or p_lng is null
     or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    raise exception 'Koordinat tidak valid.';
  end if;

  if p_accuracy is not null and p_accuracy > v_office.max_accuracy_m then
    raise exception 'Akurasi GPS terlalu rendah (± % m, maksimal % m). Coba lagi di tempat terbuka.',
      round(p_accuracy), v_office.max_accuracy_m;
  end if;

  v_dist := public.haversine_m(p_lat, p_lng, v_office.latitude, v_office.longitude);
  if v_dist > v_office.radius_m then
    raise exception 'Anda berada % m dari kantor. Absen hanya bisa dalam radius % m.',
      round(v_dist), v_office.radius_m;
  end if;

  v_today := (now() at time zone v_office.timezone)::date;

  select * into v_existing from public.attendance
   where user_id = v_user and work_date = v_today;
  if not found then
    raise exception 'Anda belum absen masuk hari ini.';
  end if;
  if v_existing.check_out is not null then
    raise exception 'Anda sudah absen pulang hari ini.';
  end if;

  update public.attendance
     set check_out = now(),
         check_out_lat = p_lat,
         check_out_lng = p_lng,
         check_out_distance_m = v_dist,
         check_out_accuracy_m = p_accuracy
   where id = v_existing.id
  returning * into v_row;

  return v_row;
end;
$$;

revoke execute on function public.clock_in(double precision, double precision, double precision) from public, anon;
revoke execute on function public.clock_out(double precision, double precision, double precision) from public, anon;
grant execute on function public.clock_in(double precision, double precision, double precision) to authenticated;
grant execute on function public.clock_out(double precision, double precision, double precision) to authenticated;

-- ---------- KEAMANAN BARIS (RLS) ----------

alter table public.profiles enable row level security;
alter table public.office_settings enable row level security;
alter table public.attendance enable row level security;

-- profiles
drop policy if exists "profiles_select_own_or_admin" on public.profiles;
create policy "profiles_select_own_or_admin" on public.profiles
  for select to authenticated
  using (id = auth.uid() or public.is_admin());

drop policy if exists "profiles_update_admin" on public.profiles;
create policy "profiles_update_admin" on public.profiles
  for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- office_settings
drop policy if exists "office_select_all" on public.office_settings;
create policy "office_select_all" on public.office_settings
  for select to authenticated using (true);

drop policy if exists "office_update_admin" on public.office_settings;
create policy "office_update_admin" on public.office_settings
  for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- attendance: hanya BACA dari klien. Menulis hanya lewat clock_in / clock_out.
drop policy if exists "attendance_select_own_or_admin" on public.attendance;
create policy "attendance_select_own_or_admin" on public.attendance
  for select to authenticated
  using (user_id = auth.uid() or public.is_admin());

-- Cabut hak tulis langsung ke tabel attendance
revoke insert, update, delete on public.attendance from anon, authenticated;
revoke all on public.profiles from anon;
revoke all on public.office_settings from anon;
revoke all on public.attendance from anon;

-- Beri hak baca/ubah secara eksplisit (Supabase terbaru tidak selalu memberi otomatis).
-- Tanpa ini, aplikasi bisa gagal membaca profil walau akun sudah ada.
-- Akses sebenarnya tetap dibatasi oleh kebijakan RLS di atas.
grant usage on schema public to authenticated;
grant select on public.profiles, public.office_settings, public.attendance to authenticated;
grant update on public.profiles, public.office_settings to authenticated;

-- ============================================================
-- SETELAH PEGAWAI PERTAMA (ANDA) MENDAFTAR, JADIKAN ADMIN:
--
--   update public.profiles set role = 'admin'
--   where id = (select id from auth.users where email = 'EMAIL_ANDA@contoh.com');
--
-- ============================================================


-- ============================================================
-- MIGRASI v2: jam kerja, hari libur, email resmi, izin/cuti, laporan
-- Jalankan di Supabase > SQL Editor > New query > Run.
-- Aman dijalankan berulang (idempotent). Data lama tidak berubah.
-- ============================================================

-- ---------- 1. JAM KERJA ----------
-- Senin-Kamis: work_start s.d. work_end. Jumat: work_start s.d. work_end_friday.
alter table public.office_settings
  add column if not exists work_start time not null default '08:00',
  add column if not exists work_end time not null default '16:30',
  add column if not exists work_end_friday time not null default '17:00',
  add column if not exists late_tolerance_min int not null default 0;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'office_late_tolerance_chk') then
    alter table public.office_settings
      add constraint office_late_tolerance_chk check (late_tolerance_min between 0 and 120);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'office_work_hours_chk') then
    alter table public.office_settings
      add constraint office_work_hours_chk check (work_start < work_end and work_start < work_end_friday);
  end if;
end $$;

-- ---------- 2. HARI LIBUR ----------
-- Hari libur tidak dihitung alpa. Diisi admin dari tab Kantor.
create table if not exists public.holidays (
  day date primary key,
  name text not null check (char_length(btrim(name)) between 1 and 60)
);

alter table public.holidays enable row level security;
drop policy if exists "holidays_admin_all" on public.holidays;
create policy "holidays_admin_all" on public.holidays
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.holidays from anon;
grant select, insert, delete on public.holidays to authenticated;

-- ---------- 3. EMAIL RESMI PEGAWAI ----------
-- Pegawai yang mendaftar dengan email di daftar ini langsung aktif.
create table if not exists public.allowed_emails (
  email text primary key check (email = lower(email) and position('@' in email) > 1),
  full_name text not null check (char_length(btrim(full_name)) between 1 and 100),
  created_at timestamptz not null default now()
);

alter table public.allowed_emails enable row level security;
drop policy if exists "allowed_admin_all" on public.allowed_emails;
create policy "allowed_admin_all" on public.allowed_emails
  for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.allowed_emails from anon;
revoke insert, update on public.allowed_emails from authenticated;   -- tambah hanya lewat add_allowed_email()
grant select, delete on public.allowed_emails to authenticated;

create or replace function public.add_allowed_email(p_email text, p_name text)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_name text := btrim(coalesce(p_name, ''));
  v_uid uuid;
begin
  if not public.is_admin() then raise exception 'Hanya admin yang boleh menambah pegawai.'; end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Format email tidak valid.'; end if;
  if char_length(v_name) = 0 or char_length(v_name) > 100 then
    raise exception 'Nama wajib diisi (maksimal 100 karakter).';
  end if;

  insert into public.allowed_emails (email, full_name) values (v_email, v_name)
  on conflict (email) do update set full_name = excluded.full_name;

  -- Bila orangnya sudah terlanjur mendaftar (menunggu persetujuan), aktifkan sekarang.
  select id into v_uid from auth.users where lower(email) = v_email;
  if v_uid is null then return false; end if;
  update public.profiles set is_active = true, full_name = v_name
   where id = v_uid and is_active = false;
  return found;
end;
$$;

create or replace function public.list_allowed_emails()
returns table (a_email text, a_name text, a_registered boolean, a_active boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Hanya admin.'; end if;
  return query
  select e.email, e.full_name, (u.id is not null), coalesce(p.is_active, false)
  from public.allowed_emails e
  left join auth.users u on lower(u.email) = e.email
  left join public.profiles p on p.id = u.id
  order by e.created_at desc;
end;
$$;

-- Pendaftar baru: aktif langsung HANYA bila emailnya ada di daftar resmi
-- dan email itu sudah terkonfirmasi. Selain itu menunggu persetujuan admin.
create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_allowed public.allowed_emails;
  v_ok boolean;
begin
  select * into v_allowed from public.allowed_emails where email = lower(new.email);
  v_ok := found and new.email_confirmed_at is not null;
  insert into public.profiles (id, full_name, is_active)
  values (
    new.id,
    coalesce(v_allowed.full_name, nullif(btrim(new.raw_user_meta_data->>'full_name'), ''), new.email),
    v_ok
  );
  return new;
end;
$$;

-- Bila konfirmasi email dinyalakan, akun resmi diaktifkan saat email dikonfirmasi.
create or replace function public.handle_user_confirmed()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.email_confirmed_at is null and new.email_confirmed_at is not null
     and exists (select 1 from public.allowed_emails where email = lower(new.email)) then
    update public.profiles set is_active = true where id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists on_auth_user_confirmed on auth.users;
create trigger on_auth_user_confirmed
  after update of email_confirmed_at on auth.users
  for each row execute function public.handle_user_confirmed();

-- ---------- 4. IZIN / CUTI ----------
create table if not exists public.leave_requests (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  leave_type text not null check (leave_type in ('cuti', 'sakit', 'izin', 'dinas')),
  start_date date not null,
  end_date date not null,
  note text not null default '' check (char_length(note) <= 60),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  created_at timestamptz not null default now(),
  decided_by uuid references public.profiles(id) on delete set null,
  decided_at timestamptz,
  check (end_date >= start_date),
  check (end_date - start_date <= 92)
);

create index if not exists leave_user_idx on public.leave_requests (user_id, start_date);
create index if not exists leave_status_idx on public.leave_requests (status);

alter table public.leave_requests enable row level security;
drop policy if exists "leave_select_own_or_admin" on public.leave_requests;
create policy "leave_select_own_or_admin" on public.leave_requests
  for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
revoke all on public.leave_requests from anon;
revoke insert, update, delete on public.leave_requests from authenticated;
grant select on public.leave_requests to authenticated;

create or replace function public.request_leave(
  p_type text, p_start date, p_end date, p_note text default ''
) returns public.leave_requests
language plpgsql security definer set search_path = public as $$
declare
  v_me public.profiles;
  v_o public.office_settings;
  v_today date;
  v_note text := btrim(coalesce(p_note, ''));
  v_row public.leave_requests;
begin
  select * into v_me from public.profiles where id = auth.uid();
  if not found or not v_me.is_active then raise exception 'Akun tidak aktif.'; end if;
  if p_type is null or p_type not in ('cuti', 'sakit', 'izin', 'dinas') then
    raise exception 'Jenis izin tidak valid.';
  end if;
  if p_start is null or p_end is null or p_end < p_start then
    raise exception 'Rentang tanggal tidak valid.';
  end if;
  if p_end - p_start > 92 then raise exception 'Maksimal 93 hari untuk satu pengajuan.'; end if;
  if char_length(v_note) > 60 then raise exception 'Keterangan maksimal 60 karakter.'; end if;

  select * into v_o from public.office_settings where id = 1;
  v_today := (now() at time zone v_o.timezone)::date;
  if p_start < v_today - 14 then
    raise exception 'Tanggal mulai tidak boleh lebih dari 14 hari ke belakang.';
  end if;
  if p_start > v_today + 365 then
    raise exception 'Tanggal mulai terlalu jauh ke depan.';
  end if;

  if exists (
    select 1 from public.leave_requests l
    where l.user_id = auth.uid()
      and l.status in ('pending', 'approved')
      and l.start_date <= p_end and l.end_date >= p_start
  ) then
    raise exception 'Sudah ada pengajuan lain pada rentang tanggal tersebut.';
  end if;

  insert into public.leave_requests (user_id, leave_type, start_date, end_date, note)
  values (auth.uid(), p_type, p_start, p_end, v_note)
  returning * into v_row;
  return v_row;
end;
$$;

create or replace function public.cancel_leave(p_id bigint)
returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.leave_requests set status = 'cancelled'
   where id = p_id and user_id = auth.uid() and status = 'pending';
  if not found then raise exception 'Pengajuan tidak ditemukan atau sudah diproses.'; end if;
end;
$$;

create or replace function public.decide_leave(p_id bigint, p_status text)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Hanya admin yang boleh memutuskan.'; end if;
  if p_status is null or p_status not in ('approved', 'rejected') then
    raise exception 'Keputusan tidak valid.';
  end if;
  update public.leave_requests
     set status = p_status, decided_by = auth.uid(), decided_at = now()
   where id = p_id and status in ('pending', 'approved', 'rejected');
  if not found then raise exception 'Pengajuan tidak ditemukan atau sudah dibatalkan.'; end if;
end;
$$;

-- ---------- 5. LAPORAN KEHADIRAN ----------
-- Satu baris per pegawai per hari kerja (Senin-Jumat, bukan hari libur), sampai hari ini.
-- Status: hadir | terlambat | cuti | sakit | izin | dinas | alpa | belum
-- Admin: semua pegawai (atau satu bila p_user diisi). Pegawai: hanya dirinya.
create or replace function public.report_attendance(
  p_from date, p_to date, p_user uuid default null
) returns table (
  r_user_id uuid, r_name text, r_day date, r_status text,
  r_check_in timestamptz, r_check_out timestamptz,
  r_late_min int, r_early_min int, r_leave_type text
)
language plpgsql stable security definer set search_path = public as $$
declare
  v_me public.profiles;
  v_o public.office_settings;
  v_today date;
  v_user uuid := p_user;
begin
  select * into v_me from public.profiles where id = auth.uid();
  if not found or not v_me.is_active then raise exception 'Akun tidak aktif.'; end if;
  if v_me.role <> 'admin' then v_user := auth.uid(); end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Rentang tanggal tidak valid.'; end if;
  if p_to - p_from > 92 then raise exception 'Rentang maksimal 93 hari.'; end if;

  select * into v_o from public.office_settings where id = 1;
  v_today := (now() at time zone v_o.timezone)::date;

  return query
  select
    e.id,
    e.full_name,
    d.day,
    case
      when a.id is not null then
        case when greatest(0, floor(extract(epoch from
               ((a.check_in at time zone v_o.timezone)::time - v_o.work_start)) / 60))::int
                  > v_o.late_tolerance_min
             then 'terlambat' else 'hadir' end
      when lv.leave_type is not null then lv.leave_type
      when d.day < v_today then 'alpa'
      else 'belum'
    end,
    a.check_in,
    a.check_out,
    case when a.id is null then null
         else greatest(0, floor(extract(epoch from
                ((a.check_in at time zone v_o.timezone)::time - v_o.work_start)) / 60))::int end,
    case when a.check_out is null then null
         else greatest(0, floor(extract(epoch from
                (case when extract(isodow from d.day) = 5 then v_o.work_end_friday else v_o.work_end end
                 - (a.check_out at time zone v_o.timezone)::time)) / 60))::int end,
    lv.leave_type
  from (
    select gs::date as day
    from generate_series(p_from::timestamp, least(p_to, v_today)::timestamp, interval '1 day') as gs
  ) d
  join public.profiles e
    on e.is_active
   and (v_user is null or e.id = v_user)
   and d.day >= (e.created_at at time zone v_o.timezone)::date
  left join public.attendance a on a.user_id = e.id and a.work_date = d.day
  left join public.holidays h on h.day = d.day
  left join lateral (
    select l.leave_type from public.leave_requests l
    where l.user_id = e.id and l.status = 'approved'
      and d.day between l.start_date and l.end_date
    order by l.id limit 1
  ) lv on true
  where (extract(isodow from d.day) between 1 and 5 or a.id is not null)
    and not (a.id is null and h.day is not null)
  order by d.day desc, e.full_name, e.id;
end;
$$;

-- ---------- 6. HAK AKSES FUNGSI ----------
revoke execute on function public.add_allowed_email(text, text) from public, anon;
revoke execute on function public.list_allowed_emails() from public, anon;
revoke execute on function public.request_leave(text, date, date, text) from public, anon;
revoke execute on function public.cancel_leave(bigint) from public, anon;
revoke execute on function public.decide_leave(bigint, text) from public, anon;
revoke execute on function public.report_attendance(date, date, uuid) from public, anon;

grant execute on function public.add_allowed_email(text, text) to authenticated;
grant execute on function public.list_allowed_emails() to authenticated;
grant execute on function public.request_leave(text, date, date, text) to authenticated;
grant execute on function public.cancel_leave(bigint) to authenticated;
grant execute on function public.decide_leave(bigint, text) to authenticated;
grant execute on function public.report_attendance(date, date, uuid) to authenticated;
