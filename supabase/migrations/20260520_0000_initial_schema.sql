-- FitTrack initial PostgreSQL schema for Supabase
-- Run this migration before 20260523_0001_session_exercises_notes_jsonb.sql
-- and apply supabase/rls_policies.sql to enable Row Level Security.

create extension if not exists pgcrypto;

-- 1. User profiles (1-to-1 with auth.users)
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text,
  avatar_url text,
  weight_kg numeric(5, 2),
  height_cm numeric(5, 2),
  gender text,
  experience_level text,
  fitness_goal text,
  bio text,
  created_at timestamptz not null default now()
);

-- Automatically provision a profile row on new user signup
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, full_name)
  values (
    new.id,
    nullif(trim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), '')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 2. Workout plans
create table if not exists public.workout_plans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  description text,
  created_at timestamptz not null default now()
);

create index if not exists idx_workout_plans_user_id
  on public.workout_plans (user_id);

-- 3. Workout sessions
create table if not exists public.workout_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  plan_id uuid references public.workout_plans (id) on delete set null,
  name text not null,
  notes text,
  date date not null default current_date,
  created_at timestamptz not null default now()
);

create index if not exists idx_workout_sessions_user_date
  on public.workout_sessions (user_id, date desc);

create index if not exists idx_workout_sessions_plan_id
  on public.workout_sessions (plan_id);

-- 4. Session exercises (notes column is upgraded to jsonb in migration 0001)
create table if not exists public.session_exercises (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.workout_sessions (id) on delete cascade,
  exercise_name text not null,
  sets integer not null default 1 check (sets > 0),
  reps integer check (reps is null or reps >= 0),
  weight_kg numeric(6, 2) check (weight_kg is null or weight_kg >= 0),
  duration_minutes integer check (duration_minutes is null or duration_minutes >= 0),
  notes text
);

create index if not exists idx_session_exercises_session_id
  on public.session_exercises (session_id);

-- 5. Progress photos (object paths reference private storage bucket `progress-photos`)
create table if not exists public.progress_photos (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  photo_url text not null,
  caption text,
  taken_at date not null default current_date,
  created_at timestamptz not null default now()
);

create index if not exists idx_progress_photos_user_taken
  on public.progress_photos (user_id, taken_at desc);
