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

-- ============================================================
-- SETELAH PEGAWAI PERTAMA (ANDA) MENDAFTAR, JADIKAN ADMIN:
--
--   update public.profiles set role = 'admin'
--   where id = (select id from auth.users where email = 'EMAIL_ANDA@contoh.com');
--
-- ============================================================
