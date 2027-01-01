-- For the Record: database setup for Supabase.
--
-- Paste this whole file into Supabase → SQL Editor → New query → Run.
-- It's safe to run again after an update: tables are only created if they're missing,
-- and every function is replaced with its latest version.
--
-- How it fits together: the app never reads or writes the tables directly. It calls the
-- functions in the "App functions" section, which check who is asking and hide what isn't
-- theirs to see yet: other people's reviews before the reveal, and who suggested what.
-- A timer runs public.tick() every 5 minutes to change weeks on Sunday at 11pm New York
-- time. The app also runs it whenever someone opens it, so weeks still change if the
-- timer is ever off.

-- =====================================================================
-- Tables
-- =====================================================================

create table if not exists public.club (
  id int primary key default 1 check (id = 1),
  name text not null default 'For the Record',
  time_zone text not null default 'America/New_York',
  -- When week 1 starts. Every later week starts 7 days later at the same local time.
  first_week_starts timestamptz not null default '2027-01-03 23:00:00 America/New_York',
  max_members int not null default 6 check (max_members between 1 and 50)
);
insert into public.club (id) values (1) on conflict (id) do nothing;
-- Where the notification sender (the Edge Function "notify") lives. The admin's phone fills it in.
alter table public.club add column if not exists push_url text check (push_url is null or push_url ~ '^https://');

create table if not exists public.members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 30),
  is_admin boolean not null default false,
  time_zone text not null default 'America/New_York' check (char_length(time_zone) between 1 and 64),
  joined_at timestamptz not null default now()
);

create table if not exists public.albums (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 200),
  artist text not null check (char_length(artist) between 1 and 200),
  year int check (year between 1800 and 2100),
  genre text not null default '' check (char_length(genre) <= 60),
  country text not null default '' check (char_length(country) <= 60),
  language text not null default '' check (char_length(language) <= 60),
  cover_url text not null default '' check (cover_url = '' or (cover_url ~ '^https://' and char_length(cover_url) <= 500)),
  spotify_id text check (spotify_id ~ '^[A-Za-z0-9]{22}$'),
  apple_id bigint,
  track_count int check (track_count between 0 and 1000),
  duration_ms int check (duration_ms >= 0),
  tracks jsonb not null default '[]'::jsonb check (jsonb_typeof(tracks) = 'array'),
  pitch text not null default '' check (char_length(pitch) <= 200),
  suggested_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
-- Albums someone logged for themselves are kept too, outside the pool.
alter table public.albums add column if not exists in_pool boolean not null default true;
-- Finer genres than Apple's (up to three, like "desert blues"), and when MusicBrainz was last asked
-- for the album's country, language and genres (see fill_album_facts).
alter table public.albums add column if not exists styles text[] not null default '{}' check (cardinality(styles) <= 3);
alter table public.albums add column if not exists facts_checked_at timestamptz;
create unique index if not exists albums_spotify_id_key on public.albums (spotify_id);
create unique index if not exists albums_apple_id_key on public.albums (apple_id);

-- One row per week that has started. The id is the week number (week 1, 2, 3...).
create table if not exists public.weeks (
  id int primary key check (id >= 1),
  starts_at timestamptz not null unique,
  ends_at timestamptz not null,
  album_id uuid unique references public.albums(id) on delete restrict,
  chosen_by text not null default 'draw' check (chosen_by in ('draw', 'lock', 'redraw', 'paused', 'empty')),
  revealed_at timestamptz,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);

-- An album someone locked in for a future week. One lock per person, one per week.
create table if not exists public.locks (
  starts_on date primary key,
  album_id uuid not null unique references public.albums(id) on delete cascade,
  locked_by uuid not null unique references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

-- Future weeks the club is taking off.
create table if not exists public.paused_weeks (
  starts_on date primary key,
  created_at timestamptz not null default now()
);

-- "I've heard it" labels on albums in the pool.
create table if not exists public.heard (
  album_id uuid not null references public.albums(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (album_id, user_id)
);

create table if not exists public.reviews (
  week_id int not null references public.weeks(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  score numeric(3,1) check (score between 0 and 10),
  favorite_track text not null default '' check (char_length(favorite_track) <= 200),
  would_relisten boolean,
  body text not null default '' check (char_length(body) <= 5000),
  submitted_at timestamptz,          -- null while it's still a draft
  is_late boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (week_id, user_id),
  check (submitted_at is null or score is not null)
);

-- A member's own listen of an album, outside the weekly club album (one per person per album).
create table if not exists public.listens (
  album_id uuid not null references public.albums(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  score numeric(3,1) not null check (score between 0 and 10),
  favorite_track text not null default '' check (char_length(favorite_track) <= 200),
  would_relisten boolean,
  body text not null default '' check (char_length(body) <= 5000),
  listened_on date not null default current_date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (album_id, user_id)
);

-- Albums someone saved to listen to later.
create table if not exists public.saved (
  album_id uuid not null references public.albums(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (album_id, user_id)
);

-- Replies under a review. A club review is named by its week and author, a listen by its album
-- and author: exactly one of week_id and album_id is set. Replies go when the review does.
create table if not exists public.replies (
  id bigint generated always as identity primary key,
  week_id int,
  album_id uuid,
  author uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now(),
  check ((week_id is null) <> (album_id is null)),
  foreign key (week_id, author) references public.reviews (week_id, user_id) on delete cascade,
  foreign key (album_id, author) references public.listens (album_id, user_id) on delete cascade
);
create index if not exists replies_review_idx on public.replies (week_id, author) where week_id is not null;
create index if not exists replies_listen_idx on public.replies (album_id, author) where album_id is not null;

-- Emoji reactions, on the same two kinds of review. Each person uses each emoji once per review.
create table if not exists public.reactions (
  id bigint generated always as identity primary key,
  week_id int,
  album_id uuid,
  author uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  emoji text not null check (char_length(emoji) between 1 and 16),
  created_at timestamptz not null default now(),
  check ((week_id is null) <> (album_id is null)),
  foreign key (week_id, author) references public.reviews (week_id, user_id) on delete cascade,
  foreign key (album_id, author) references public.listens (album_id, user_id) on delete cascade
);
create unique index if not exists reactions_review_once on public.reactions (week_id, author, user_id, emoji) where week_id is not null;
create unique index if not exists reactions_listen_once on public.reactions (album_id, author, user_id, emoji) where album_id is not null;

-- Listens someone deleted, kept for 30 days so they can come back exactly as they were, with the
-- replies and reactions that went with them. The timer clears older ones.
create table if not exists public.deleted_listens (
  id bigint generated always as identity primary key,
  album_id uuid not null references public.albums(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  listen jsonb not null,
  replies jsonb not null default '[]'::jsonb,
  reactions jsonb not null default '[]'::jsonb,
  deleted_at timestamptz not null default now()
);
create index if not exists deleted_listens_user_idx on public.deleted_listens (user_id, deleted_at desc);

-- When the check-in workflow last called (see public.check_in).
create table if not exists public.check_ins (
  id int primary key default 1 check (id = 1),
  last_at timestamptz not null default now(),
  total bigint not null default 0
);

-- Phones that turned notifications on (a member can have several).
create table if not exists public.push_subscriptions (
  endpoint text primary key check (endpoint ~ '^https://'),
  user_id uuid not null references auth.users(id) on delete cascade,
  p256dh text not null,
  auth text not null,
  user_agent text not null default '',
  created_at timestamptz not null default now(),
  last_ok_at timestamptz
);

-- Notifications waiting to go out (and a month of sent ones). One of each kind per person per week.
create table if not exists public.push_outbox (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('album', 'reveal', 'last_call', 'test')),
  week_id int,
  title text not null,
  body text not null default '',
  url text not null default './',
  send_after timestamptz not null default now(),
  claimed_at timestamptz,
  attempts int not null default 0,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, kind, week_id)
);

-- =====================================================================
-- Time helpers
-- =====================================================================

-- The current time. Tests and the local demo set app.now to move the clock.
create or replace function public.clock() returns timestamptz
language sql stable set search_path = public, pg_temp as $$
  select coalesce(nullif(current_setting('app.now', true), '')::timestamptz, now())
$$;

-- The local date (in the club's time zone) week 1 starts on.
create or replace function public.first_week_on() returns date
language sql stable set search_path = public, pg_temp as $$
  select (first_week_starts at time zone time_zone)::date from club where id = 1
$$;

-- The moment the week that begins on local date d starts.
create or replace function public.week_start_at(d date) returns timestamptz
language sql stable set search_path = public, pg_temp as $$
  select (d + (first_week_starts at time zone time_zone)::time) at time zone time_zone from club where id = 1
$$;

-- Week number <-> the local date that week begins on.
create or replace function public.week_on(n int) returns date
language sql stable set search_path = public, pg_temp as $$
  select first_week_on() + (n - 1) * 7
$$;

create or replace function public.week_no(d date) returns int
language sql stable set search_path = public, pg_temp as $$
  select (d - first_week_on()) / 7 + 1
$$;

-- Number of the week running at time t (0 before week 1). Counts in local wall-clock time,
-- so daylight saving changes don't shift the Sunday changeover.
create or replace function public.week_no_at(t timestamptz) returns int
language sql stable set search_path = public, pg_temp as $$
  select case when t < c.first_week_starts then 0
    else floor(extract(epoch from ((t at time zone c.time_zone) - (c.first_week_starts at time zone c.time_zone))) / 604800)::int + 1
  end
  from club c where c.id = 1
$$;

-- =====================================================================
-- JSON builders (what the app gets to see)
-- =====================================================================

create or replace function public.album_json(a public.albums, p_full boolean default false) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', a.id, 'title', a.title, 'artist', a.artist, 'year', a.year, 'genre', a.genre,
    'country', a.country, 'language', a.language, 'styles', to_jsonb(a.styles), 'cover_url', a.cover_url,
    'spotify_id', a.spotify_id,
    'spotify_url', case when a.spotify_id is null then null else 'https://open.spotify.com/album/' || a.spotify_id end,
    'apple_id', a.apple_id, 'track_count', a.track_count, 'duration_ms', a.duration_ms,
    'pitch', a.pitch, 'created_at', a.created_at)
  || case when p_full then jsonb_build_object('tracks', a.tracks) else '{}'::jsonb end
$$;

create or replace function public.review_json(r public.reviews) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'user_id', r.user_id, 'score', r.score, 'favorite_track', r.favorite_track,
    'would_relisten', r.would_relisten, 'body', r.body, 'submitted_at', r.submitted_at,
    'is_late', r.is_late, 'updated_at', r.updated_at)
$$;

-- Whether a review is out in the open, so the club can reply and react: 'open', 'sealed' (not
-- revealed yet) or 'missing'. Pass a week for a club review, or an album for a listen.
-- A club review opens at the reveal; a listen of an album waiting in the pool (or of this
-- week's album, before the reveal) stays sealed until the club has played it.
create or replace function public.thread_state(p_week int, p_album uuid, p_author uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when p_author is null or (p_week is null) = (p_album is null) then 'missing'
    when p_week is not null then coalesce((
        select case when w.revealed_at is not null then 'open' else 'sealed' end
          from reviews r join weeks w on w.id = r.week_id
         where r.week_id = p_week and r.user_id = p_author and r.submitted_at is not null), 'missing')
    else coalesce((
        select case when (w.id is null and a.in_pool) or (w.id is not null and w.revealed_at is null)
                    then 'sealed' else 'open' end
          from listens l join albums a on a.id = l.album_id left join weeks w on w.album_id = a.id
         where l.album_id = p_album and l.user_id = p_author), 'missing')
  end
$$;

-- The replies and reactions on one review, as the caller sees them.
create or replace function public.thread_json(p_week int, p_album uuid, p_author uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'week', p_week, 'album', p_album, 'author', p_author,
    'open', thread_state(p_week, p_album, p_author) = 'open',
    'replies', coalesce((
        select jsonb_agg(jsonb_build_object('id', x.id, 'user_id', x.user_id, 'name', m.display_name,
                                            'body', x.body, 'at', x.created_at) order by x.created_at, x.id)
          from replies x join members m on m.user_id = x.user_id
         where x.author = p_author and x.week_id is not distinct from p_week
           and x.album_id is not distinct from p_album), '[]'::jsonb),
    -- One entry per emoji, in the order they were first used, with who used it.
    'reactions', coalesce((
        select jsonb_agg(jsonb_build_object('emoji', g.emoji, 'count', g.n, 'mine', g.mine, 'who', g.who)
                         order by g.first_at, g.emoji)
          from (select x.emoji, count(*)::int as n, min(x.created_at) as first_at,
                       coalesce(bool_or(x.user_id = auth.uid()), false) as mine,
                       jsonb_agg(jsonb_build_object('user_id', x.user_id, 'name', m.display_name)
                                 order by x.created_at) as who
                  from reactions x join members m on m.user_id = x.user_id
                 where x.author = p_author and x.week_id is not distinct from p_week
                   and x.album_id is not distinct from p_album
                 group by x.emoji) g), '[]'::jsonb))
$$;

-- Albums waiting to be played. Nobody's name is attached: you only see which ones are yours,
-- and which week you locked one in for. Other people's locks stay a surprise.
create or replace function public.pool_json() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(album_json(a) || jsonb_build_object(
      'mine', coalesce(a.suggested_by = auth.uid(), false),
      'heard_by', (select coalesce(jsonb_agg(m.display_name order by m.joined_at), '[]'::jsonb)
                     from heard h join members m on m.user_id = h.user_id where h.album_id = a.id),
      'heard_by_me', exists (select 1 from heard h where h.album_id = a.id and h.user_id = auth.uid()),
      'locked_on', case when l.locked_by = auth.uid() then l.starts_on end,
      'locked_week', case when l.locked_by = auth.uid() then week_no(l.starts_on) end,
      'locked_by_me', coalesce(l.locked_by = auth.uid(), false)
    ) order by a.created_at desc), '[]'::jsonb)
  from albums a
  left join locks l on l.album_id = a.id
  where a.in_pool and not exists (select 1 from weeks w where w.album_id = a.id)
$$;

-- One week as the caller may see it: reviews and the suggester only after the reveal.
create or replace function public.week_json(p_week int) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_me uuid := auth.uid();
  v_week weeks;
  v_album albums;
  v_revealed boolean;
  v_unlocked boolean;
begin
  select * into v_week from weeks where id = p_week;
  if not found then return null; end if;
  v_revealed := v_week.revealed_at is not null;
  if v_week.album_id is not null then
    select * into v_album from albums where id = v_week.album_id;
  end if;
  -- Scores show once you've given your own: a review on the record, or a listen you logged earlier.
  v_unlocked := exists (select 1 from reviews r where r.week_id = v_week.id and r.user_id = v_me and r.submitted_at is not null)
             or exists (select 1 from listens l where l.album_id = v_week.album_id and l.user_id = v_me);
  return jsonb_build_object(
    'id', v_week.id,
    'starts_at', v_week.starts_at,
    'ends_at', v_week.ends_at,
    'revealed_at', v_week.revealed_at,
    'chosen_by', v_week.chosen_by,
    'unlocked', v_unlocked,
    'album', case when v_week.album_id is null then null else album_json(v_album, true) end,
    'suggested_by_me', coalesce(v_album.suggested_by = v_me, false),
    'suggester', case when v_revealed and v_album.suggested_by is not null then
        (select jsonb_build_object('user_id', m.user_id, 'name', m.display_name)
           from members m where m.user_id = v_album.suggested_by) end,
    'progress', (select coalesce(jsonb_agg(jsonb_build_object(
          'user_id', m.user_id, 'name', m.display_name,
          'submitted', r.submitted_at is not null) order by m.joined_at), '[]'::jsonb)
        from members m left join reviews r on r.week_id = v_week.id and r.user_id = m.user_id),
    'my_review', (select review_json(r) from reviews r where r.week_id = v_week.id and r.user_id = v_me),
    -- Ordered by score only for people who may see scores, so the order doesn't give them away.
    'reviews', case when v_revealed then
        (select coalesce(jsonb_agg(jsonb_build_object(
            'user_id', r.user_id, 'name', m.display_name,
            'score', case when v_unlocked then r.score end,
            'would_relisten', case when v_unlocked then r.would_relisten end,
            'favorite_track', r.favorite_track, 'body', r.body,
            'submitted_at', r.submitted_at, 'is_late', r.is_late, 'updated_at', r.updated_at,
            'thread', thread_json(v_week.id, null, r.user_id))
            order by case when v_unlocked then r.score end desc nulls last, r.submitted_at), '[]'::jsonb)
           from reviews r join members m on m.user_id = r.user_id
          where r.week_id = v_week.id and r.submitted_at is not null) end,
    'average', case when v_revealed and v_unlocked then
        (select round(avg(r.score), 1) from reviews r
          where r.week_id = v_week.id and r.submitted_at is not null) end,
    -- Listens logged while the album was still in the pool: revealed with the club's reviews.
    'heard_before', case when v_revealed and v_week.album_id is not null then
        (select coalesce(jsonb_agg(jsonb_build_object(
            'user_id', l.user_id, 'name', m.display_name,
            'score', case when v_unlocked then l.score end,
            'would_relisten', case when v_unlocked then l.would_relisten end,
            'favorite_track', l.favorite_track, 'body', l.body, 'listened_on', l.listened_on,
            'thread', thread_json(null, v_week.album_id, l.user_id))
            order by l.created_at), '[]'::jsonb)
           from listens l join members m on m.user_id = l.user_id
          where l.album_id = v_week.album_id) end
  );
end $$;

-- =====================================================================
-- The weekly cycle
-- =====================================================================

-- Pick a random album from the pool, avoiding last week's suggester and genre.
-- If that rules everything out it drops the genre rule first, then the suggester rule.
create or replace function public.draw_album(p_week int, p_exclude uuid default null) returns uuid
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_prev_by uuid;
  v_prev_genre text;
  v_members int := (select count(*) from members);
  v_pick uuid;
begin
  select a.suggested_by, lower(btrim(a.genre)) into v_prev_by, v_prev_genre
    from weeks w join albums a on a.id = w.album_id
   where w.id < p_week
   order by w.id desc limit 1;

  select c.id into v_pick
    from (
      select a.id, a.suggested_by, a.genre,
             -- How many members have heard it: "I've heard it" labels plus logged listens.
             (select count(*) from (
                select h.user_id from heard h where h.album_id = a.id
                union
                select l.user_id from listens l where l.album_id = a.id) u) as heard
        from albums a
       where a.in_pool
         and not exists (select 1 from weeks w where w.album_id = a.id)
         and not exists (select 1 from locks l where l.album_id = a.id)
         and a.id is distinct from p_exclude
    ) c
   order by
     -- Albums most of the club has heard only come up when nothing else is left.
     case when v_members > 0 and c.heard * 2 > v_members then 1 else 0 end,
     -- Avoid last week's suggester and genre where possible.
     case
       when (v_prev_by is null or c.suggested_by is distinct from v_prev_by)
        and (coalesce(v_prev_genre, '') = '' or lower(btrim(c.genre)) <> v_prev_genre) then 0
       when v_prev_by is null or c.suggested_by is distinct from v_prev_by then 1
       else 2
     end,
     -- A weighted lottery: every member who has heard an album lowers its odds.
     -ln(1 - random()) * (1 + c.heard)
   limit 1;
  return v_pick;
end $$;

create or replace function public.open_week(p_week int) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_on date := week_on(p_week);
  v_lock locks;
  v_pick uuid;
  v_how text;
begin
  if exists (select 1 from weeks where id = p_week) then return; end if;
  if exists (select 1 from paused_weeks where starts_on = v_on) then
    v_pick := null;
    v_how := 'paused';
  else
    select * into v_lock from locks where starts_on = v_on;
    if found then
      v_pick := v_lock.album_id;
      v_how := 'lock';
      delete from locks where starts_on = v_on;
    else
      v_pick := draw_album(p_week);
      v_how := case when v_pick is null then 'empty' else 'draw' end;
    end if;
  end if;
  insert into weeks (id, starts_at, ends_at, album_id, chosen_by)
  values (p_week, week_start_at(v_on), week_start_at(v_on + 7), v_pick, v_how)
  on conflict (id) do nothing;
end $$;

-- Reveal every week whose deadline has passed, and open the week that's running now.
-- Weeks nobody was around for are skipped rather than drawn.
create or replace function public.tick() returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_now timestamptz := clock();
  v_no int := week_no_at(v_now);
  v_revealed int;
  v_opened int;
begin
  if v_no < 1 then return; end if;
  if exists (select 1 from weeks where id = v_no)
     and not exists (select 1 from weeks where revealed_at is null and ends_at <= v_now) then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtext('for-the-record-tick'));
  with r as (update weeks set revealed_at = ends_at where revealed_at is null and ends_at <= v_now returning id)
  select max(id) into v_revealed from r;
  if not exists (select 1 from weeks where id = v_no) then
    perform open_week(v_no);
    v_opened := v_no;
  end if;
  perform notify_changeover(v_opened, v_revealed);
end $$;

-- =====================================================================
-- App functions (the only ones the app can call)
-- =====================================================================

create or replace function public.require_member() returns public.members
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_member members;
begin
  if auth.uid() is null then raise exception 'Please sign in first.'; end if;
  select * into v_member from members where user_id = auth.uid();
  if not found then raise exception 'You''re not in the club yet.'; end if;
  return v_member;
end $$;

create or replace function public.require_admin() returns public.members
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_member members := require_member();
begin
  if not v_member.is_admin then raise exception 'Only the club admin can do that.'; end if;
  return v_member;
end $$;

-- Finer genres as the app sends them (a list of names): trimmed, lowercase, no repeats, at most three.
create or replace function public.styles_from(p jsonb) returns text[]
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(array_agg(d.x order by d.o), '{}') from (
    select s.x, min(s.o) as o
      from (select lower(btrim(t.e)) as x, t.o
              from jsonb_array_elements_text(case when jsonb_typeof(p) = 'array' then p else '[]'::jsonb end)
                   with ordinality as t(e, o)) s
     where s.x <> ''
     group by s.x
     order by min(s.o)
     limit 3) d
$$;

create or replace function public.check_album_text(p jsonb) returns void
language plpgsql immutable set search_path = public, pg_temp as $$
begin
  if jsonb_typeof(p->'styles') = 'array' then
    if jsonb_array_length(p->'styles') > 3 then raise exception 'Up to three finer genres, please.'; end if;
    if exists (select 1 from jsonb_array_elements(p->'styles') e
                where jsonb_typeof(e) <> 'string' or char_length(e #>> '{}') > 40) then
      raise exception 'Keep each finer genre to 40 characters or fewer.';
    end if;
  elsif p ? 'styles' and jsonb_typeof(p->'styles') <> 'null' then
    raise exception 'Finer genres should be a list.';
  end if;
  if char_length(coalesce(p->>'pitch', '')) > 200 then raise exception 'Keep the pitch to 200 characters or fewer.'; end if;
  if char_length(coalesce(p->>'genre', '')) > 60 then raise exception 'Keep the genre to 60 characters or fewer.'; end if;
  if char_length(coalesce(p->>'country', '')) > 60 then raise exception 'Keep the country to 60 characters or fewer.'; end if;
  if char_length(coalesce(p->>'language', '')) > 60 then raise exception 'Keep the language to 60 characters or fewer.'; end if;
end $$;

-- Everything the app shows, in one call.
create or replace function public.get_state() returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_me uuid := auth.uid();
  v_member members;
  v_club club;
  v_now timestamptz;
  v_no int;
  v_cur int;
  v_prev int;
begin
  if v_me is null then raise exception 'Please sign in first.'; end if;
  perform tick();
  v_now := clock();
  select * into v_club from club where id = 1;
  select * into v_member from members where user_id = v_me;
  if not found then
    return jsonb_build_object(
      'joined', false,
      'club', jsonb_build_object('name', v_club.name),
      'member_count', (select count(*) from members),
      'full', (select count(*) from members) >= v_club.max_members);
  end if;
  v_no := greatest(week_no_at(v_now), 0);
  select max(id) into v_cur from weeks where starts_at <= v_now;
  select max(id) into v_prev from weeks where id < v_cur;
  return jsonb_build_object(
    'joined', true,
    'now', v_now,
    'club', jsonb_build_object('name', v_club.name, 'time_zone', v_club.time_zone,
                               'first_week_starts', v_club.first_week_starts),
    'me', jsonb_build_object('user_id', v_member.user_id, 'name', v_member.display_name,
                             'is_admin', v_member.is_admin, 'time_zone', v_member.time_zone),
    'members', (select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'name', m.display_name,
                                                    'is_admin', m.is_admin) order by m.joined_at)
                  from members m),
    'current', week_json(v_cur),
    'previous', week_json(v_prev),
    'next_week_starts', week_start_at(week_on(v_no + 1)),
    'push_ready', v_club.push_url is not null,
    'spotify', spotify_ready(),
    'pool', pool_json(),
    'upcoming', (select jsonb_agg(jsonb_build_object(
          'week', n, 'starts_on', week_on(n), 'starts_at', week_start_at(week_on(n)),
          'locked', exists (select 1 from locks l where l.starts_on = week_on(n)),
          'paused', exists (select 1 from paused_weeks p where p.starts_on = week_on(n)))
          order by n)
        from generate_series(v_no + 1, v_no + 12) as n)
  );
end $$;

-- Join the club (the first person to join becomes the admin), or update your name.
create or replace function public.join_club(p_name text, p_time_zone text default null) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_me uuid := auth.uid();
  v_name text := btrim(coalesce(p_name, ''));
  v_tz text := btrim(coalesce(p_time_zone, ''));
  v_count int;
  v_max int;
begin
  if v_me is null then raise exception 'Please sign in first.'; end if;
  if v_name = '' then raise exception 'Enter your name.'; end if;
  if char_length(v_name) > 30 then raise exception 'Keep your name to 30 characters or fewer.'; end if;
  if v_tz = '' or not exists (select 1 from pg_timezone_names where name = v_tz) then v_tz := null; end if;
  perform pg_advisory_xact_lock(hashtext('for-the-record-join'));
  if exists (select 1 from members where lower(display_name) = lower(v_name) and user_id <> v_me) then
    raise exception 'Someone in the club already goes by %. Try another name.', v_name;
  end if;
  if exists (select 1 from members where user_id = v_me) then
    update members set display_name = v_name, time_zone = coalesce(v_tz, time_zone) where user_id = v_me;
  else
    select count(*) into v_count from members;
    select max_members into v_max from club where id = 1;
    if v_count >= v_max then raise exception 'The club is full.'; end if;
    insert into members (user_id, display_name, is_admin, time_zone)
    values (v_me, v_name, v_count = 0, coalesce(v_tz, 'America/New_York'));
  end if;
  return get_state();
end $$;

create or replace function public.suggest_album(p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_member members := require_member();
  v_title text := btrim(coalesce(p->>'title', ''));
  v_artist text := btrim(coalesce(p->>'artist', ''));
  v_spotify text := nullif(btrim(coalesce(p->>'spotify_id', '')), '');
  v_cover text := btrim(coalesce(p->>'cover_url', ''));
  v_year int;
  v_apple bigint;
  v_track_count int;
  v_duration int;
  v_played int;
  v_existing uuid;
  v_existing_in_pool boolean;
begin
  if v_title = '' or v_artist = '' then raise exception 'An album needs a title and an artist.'; end if;
  if char_length(v_title) > 200 or char_length(v_artist) > 200 then raise exception 'That title or artist name is too long.'; end if;
  begin
    v_year := nullif(p->>'year', '')::int;
    v_apple := nullif(p->>'apple_id', '')::bigint;
    v_track_count := nullif(p->>'track_count', '')::int;
    v_duration := nullif(p->>'duration_ms', '')::int;
  exception when others then
    raise exception 'Some of the album details aren''t valid numbers.';
  end;
  if v_year is not null and (v_year < 1800 or v_year > 2100) then raise exception 'That year doesn''t look right.'; end if;
  if v_spotify is not null and v_spotify !~ '^[A-Za-z0-9]{22}$' then raise exception 'That doesn''t look like a Spotify album link.'; end if;
  if v_cover !~ '^https://' then v_cover := ''; end if;
  perform check_album_text(p);

  select w.id into v_played
    from albums a join weeks w on w.album_id = a.id
   where (v_spotify is not null and a.spotify_id = v_spotify)
      or (v_apple is not null and a.apple_id = v_apple)
      or (lower(a.title) = lower(v_title) and lower(a.artist) = lower(v_artist) and a.year is not distinct from v_year)
   limit 1;
  if v_played is not null then raise exception 'The club already listened to that one, in week %.', v_played; end if;
  select a.id, a.in_pool into v_existing, v_existing_in_pool from albums a
   where (v_spotify is not null and a.spotify_id = v_spotify)
      or (v_apple is not null and a.apple_id = v_apple)
      or (lower(a.title) = lower(v_title) and lower(a.artist) = lower(v_artist) and a.year is not distinct from v_year)
   order by a.in_pool desc
   limit 1;
  if v_existing is not null and v_existing_in_pool then
    raise exception 'That album is already in the pool.';
  end if;
  if v_existing is not null then
    -- Someone logged it for themselves; now it joins the pool as this person's suggestion.
    update albums set
      in_pool = true,
      suggested_by = v_member.user_id,
      pitch = btrim(coalesce(p->>'pitch', '')),
      genre = coalesce(nullif(btrim(coalesce(p->>'genre', '')), ''), genre),
      country = coalesce(nullif(btrim(coalesce(p->>'country', '')), ''), country),
      language = coalesce(nullif(btrim(coalesce(p->>'language', '')), ''), language),
      styles = case when cardinality(styles) = 0 then styles_from(p->'styles') else styles end,
      facts_checked_at = case when p->>'facts_checked' = 'true' then clock() else facts_checked_at end,
      cover_url = case when cover_url = '' then left(v_cover, 500) else cover_url end,
      spotify_id = coalesce(spotify_id, v_spotify),
      apple_id = coalesce(apple_id, v_apple),
      year = coalesce(year, v_year),
      track_count = coalesce(track_count, v_track_count),
      duration_ms = coalesce(duration_ms, v_duration),
      tracks = case when jsonb_array_length(tracks) = 0 and jsonb_typeof(p->'tracks') = 'array' then p->'tracks' else tracks end
    where id = v_existing;
    return get_state();
  end if;

  insert into albums (title, artist, year, genre, country, language, cover_url, spotify_id, apple_id,
                      track_count, duration_ms, tracks, pitch, suggested_by, styles, facts_checked_at)
  values (v_title, v_artist, v_year,
          btrim(coalesce(p->>'genre', '')), btrim(coalesce(p->>'country', '')), btrim(coalesce(p->>'language', '')),
          left(v_cover, 500), v_spotify, v_apple, v_track_count, v_duration,
          case when jsonb_typeof(p->'tracks') = 'array' then p->'tracks' else '[]'::jsonb end,
          btrim(coalesce(p->>'pitch', '')), v_member.user_id,
          styles_from(p->'styles'), case when p->>'facts_checked' = 'true' then clock() end);
  return get_state();
end $$;

-- Whoever suggested an album can edit its details while it's in the pool; the admin always can.
create or replace function public.update_album(p_album uuid, p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_member members := require_member();
  v_album albums;
  v_spotify text;
begin
  select * into v_album from albums where id = p_album;
  if not found then raise exception 'That album isn''t in the pool any more.'; end if;
  if not v_member.is_admin then
    if v_album.suggested_by is distinct from v_member.user_id then
      raise exception 'Only whoever suggested it, or the admin, can edit it.';
    end if;
    if exists (select 1 from weeks where album_id = p_album) then
      raise exception 'It''s been played, so only the admin can edit it now.';
    end if;
  end if;
  if p ? 'spotify_id' then
    v_spotify := nullif(btrim(coalesce(p->>'spotify_id', '')), '');
    if v_spotify is not null and v_spotify !~ '^[A-Za-z0-9]{22}$' then
      raise exception 'That doesn''t look like a Spotify album link.';
    end if;
    if v_spotify is not null and exists (select 1 from albums where spotify_id = v_spotify and id <> p_album) then
      raise exception 'Another album already has that Spotify link.';
    end if;
  end if;
  perform check_album_text(p);
  update albums set
    genre = case when p ? 'genre' then btrim(coalesce(p->>'genre', '')) else genre end,
    country = case when p ? 'country' then btrim(coalesce(p->>'country', '')) else country end,
    language = case when p ? 'language' then btrim(coalesce(p->>'language', '')) else language end,
    pitch = case when p ? 'pitch' then btrim(coalesce(p->>'pitch', '')) else pitch end,
    styles = case when p ? 'styles' then styles_from(p->'styles') else styles end,
    spotify_id = case when p ? 'spotify_id' then v_spotify else spotify_id end
  where id = p_album;
  return get_state();
end $$;

create or replace function public.remove_album(p_album uuid) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v_admin members := require_admin();
begin
  if exists (select 1 from weeks where album_id = p_album) then
    raise exception 'Albums the club has listened to stay in the catalogue.';
  end if;
  if exists (select 1 from listens where album_id = p_album) or exists (select 1 from saved where album_id = p_album)
     or exists (select 1 from deleted_listens where album_id = p_album) then
    -- People logged or saved it (or deleted a listen they may restore), so it leaves the pool
    -- but stays in their records.
    update albums set in_pool = false where id = p_album;
    delete from locks where album_id = p_album;
  else
    delete from albums where id = p_album;
  end if;
  return get_state();
end $$;

create or replace function public.set_heard(p_album uuid, p_heard boolean) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v_member members := require_member();
begin
  if not exists (select 1 from albums where id = p_album) then
    raise exception 'That album isn''t in the pool any more.';
  end if;
  if p_heard then
    insert into heard (album_id, user_id) values (p_album, v_member.user_id) on conflict do nothing;
  else
    delete from heard where album_id = p_album and user_id = v_member.user_id;
  end if;
  return get_state();
end $$;

create or replace function public.lock_album(p_album uuid, p_starts_on date) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_member members := require_member();
  v_no int;
  v_now_no int;
begin
  perform tick();
  v_now_no := greatest(week_no_at(clock()), 0);
  v_no := week_no(p_starts_on);
  if p_starts_on is null or week_on(v_no) <> p_starts_on then raise exception 'Pick one of the listed weeks.'; end if;
  if v_no <= v_now_no then raise exception 'That week has already started.'; end if;
  if v_no > v_now_no + 26 then raise exception 'You can lock up to 26 weeks ahead.'; end if;
  if not exists (select 1 from albums where id = p_album and in_pool) then raise exception 'That album isn''t in the pool any more.'; end if;
  if exists (select 1 from weeks where album_id = p_album) then raise exception 'The club has already listened to that one.'; end if;
  if exists (select 1 from paused_weeks where starts_on = p_starts_on) then raise exception 'The club is taking that week off.'; end if;
  if exists (select 1 from locks where locked_by = v_member.user_id) then
    raise exception 'You already have a week locked. Cancel that lock to use it on something else.';
  end if;
  if exists (select 1 from locks where album_id = p_album) then raise exception 'That album is already locked in for another week.'; end if;
  if exists (select 1 from locks where starts_on = p_starts_on) then raise exception 'Someone already locked that week.'; end if;
  insert into locks (starts_on, album_id, locked_by) values (p_starts_on, p_album, v_member.user_id);
  return get_state();
end $$;

create or replace function public.cancel_lock() returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v_member members := require_member();
begin
  delete from locks where locked_by = v_member.user_id;
  return get_state();
end $$;

-- Save a draft, or put it on the record (p_submit). Editable until the reveal.
-- After the reveal, anyone who hadn't submitted can still add a review; it's marked late.
create or replace function public.save_review(
  p_week int, p_score numeric, p_favorite_track text, p_would_relisten boolean, p_body text, p_submit boolean
) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_member members := require_member();
  v_now timestamptz;
  v_week weeks;
  v_old reviews;
  v_late boolean := false;
  v_score numeric := round(p_score, 1);
  v_submit boolean := coalesce(p_submit, false);
begin
  perform tick();
  perform pg_advisory_xact_lock(hashtext('for-the-record-review'));
  v_now := clock();
  select * into v_week from weeks where id = p_week;
  if not found or v_week.album_id is null then raise exception 'There''s no album to review that week.'; end if;
  if v_week.starts_at > v_now then raise exception 'That week hasn''t started yet.'; end if;
  select * into v_old from reviews where week_id = p_week and user_id = v_member.user_id;
  if v_week.revealed_at is not null then
    if v_old.submitted_at is not null then raise exception 'Reviews are locked once they''re revealed.'; end if;
    v_late := true;
  end if;
  if v_score is not null and (v_score < 0 or v_score > 10) then raise exception 'Scores go from 0.0 to 10.0.'; end if;
  if v_score is null and (v_submit or v_old.submitted_at is not null) then
    raise exception 'Add a score before putting it on the record.';
  end if;
  if char_length(coalesce(p_body, '')) > 5000 then raise exception 'Keep your review under 5,000 characters.'; end if;

  insert into reviews as rv (week_id, user_id, score, favorite_track, would_relisten, body, submitted_at, is_late, updated_at)
  values (p_week, v_member.user_id, v_score, left(btrim(coalesce(p_favorite_track, '')), 200), p_would_relisten,
          coalesce(p_body, ''), case when v_submit then v_now end, v_late and v_submit, v_now)
  on conflict (week_id, user_id) do update set
    score = excluded.score,
    favorite_track = excluded.favorite_track,
    would_relisten = excluded.would_relisten,
    body = excluded.body,
    updated_at = excluded.updated_at,
    submitted_at = coalesce(rv.submitted_at, excluded.submitted_at),
    is_late = rv.is_late or excluded.is_late;

  -- Everyone's in: reveal now instead of waiting for Sunday.
  if v_submit and not v_late and (select count(*) from members) >= 2 and not exists (
      select 1 from members m where not exists (
        select 1 from reviews r where r.week_id = p_week and r.user_id = m.user_id and r.submitted_at is not null)) then
    update weeks set revealed_at = v_now where id = p_week and revealed_at is null;
    if found then perform notify_reveal(p_week, v_member.user_id); end if;
  end if;
  return get_state();
end $$;

-- Admin: swap this week's album for another random one (only before anyone has submitted).
create or replace function public.admin_redraw() returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_admin members := require_admin();
  v_no int;
  v_week weeks;
  v_pick uuid;
begin
  perform tick();
  v_no := week_no_at(clock());
  select * into v_week from weeks where id = v_no;
  if not found then raise exception 'The first week hasn''t started yet.'; end if;
  if v_week.revealed_at is not null then raise exception 'This week''s reviews are already revealed.'; end if;
  if exists (select 1 from reviews where week_id = v_no and submitted_at is not null) then
    raise exception 'Someone already put this album on the record, so it can''t be swapped.';
  end if;
  v_pick := draw_album(v_no, v_week.album_id);
  if v_pick is null then raise exception 'There''s nothing else in the pool to draw.'; end if;
  delete from reviews where week_id = v_no;
  update weeks set album_id = v_pick, chosen_by = 'redraw' where id = v_no;
  return get_state();
end $$;

-- Admin: take a future week off (no album), or put it back.
create or replace function public.admin_set_paused(p_starts_on date, p_paused boolean) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_admin members := require_admin();
  v_no int;
begin
  perform tick();
  v_no := week_no(p_starts_on);
  if p_starts_on is null or week_on(v_no) <> p_starts_on then raise exception 'Pick one of the listed weeks.'; end if;
  if v_no <= greatest(week_no_at(clock()), 0) then raise exception 'That week has already started.'; end if;
  if p_paused then
    delete from locks where starts_on = p_starts_on;
    insert into paused_weeks (starts_on) values (p_starts_on) on conflict do nothing;
  else
    delete from paused_weeks where starts_on = p_starts_on;
  end if;
  return get_state();
end $$;

-- =====================================================================
-- Records: everyone's listens, club albums and their own
-- =====================================================================
-- Rules: everyone sees written reviews, but scores only once they've given their own score for
-- that album. Listens of an album that's waiting in the pool (or is this week's, before the
-- reveal) stay sealed: others only see who has heard it.

-- Every score given to an album: listens, plus club reviews once that week is revealed.
create or replace function public.album_entries(p_album uuid)
returns table (user_id uuid, score numeric, at timestamptz, kind text)
language sql stable security definer set search_path = public, pg_temp as $$
  select l.user_id, l.score, l.updated_at, 'listen' from listens l where l.album_id = p_album
  union all
  select r.user_id, r.score, r.submitted_at, 'review'
    from reviews r join weeks w on w.id = r.week_id
   where w.album_id = p_album and r.submitted_at is not null and w.revealed_at is not null
$$;

-- An album that's already known (same Spotify or Apple id, or title, artist and year), or a new one outside the pool.
create or replace function public.find_or_add_album(p jsonb, p_by uuid) returns uuid
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_title text := btrim(coalesce(p->>'title', ''));
  v_artist text := btrim(coalesce(p->>'artist', ''));
  v_spotify text := nullif(btrim(coalesce(p->>'spotify_id', '')), '');
  v_cover text := btrim(coalesce(p->>'cover_url', ''));
  v_year int;
  v_apple bigint;
  v_track_count int;
  v_duration int;
  v_id uuid;
begin
  if v_title = '' or v_artist = '' then raise exception 'An album needs a title and an artist.'; end if;
  if char_length(v_title) > 200 or char_length(v_artist) > 200 then raise exception 'That title or artist name is too long.'; end if;
  begin
    v_year := nullif(p->>'year', '')::int;
    v_apple := nullif(p->>'apple_id', '')::bigint;
    v_track_count := nullif(p->>'track_count', '')::int;
    v_duration := nullif(p->>'duration_ms', '')::int;
  exception when others then
    raise exception 'Some of the album details aren''t valid numbers.';
  end;
  if v_year is not null and (v_year < 1800 or v_year > 2100) then raise exception 'That year doesn''t look right.'; end if;
  if v_spotify is not null and v_spotify !~ '^[A-Za-z0-9]{22}$' then raise exception 'That doesn''t look like a Spotify album link.'; end if;
  if v_cover !~ '^https://' then v_cover := ''; end if;
  perform check_album_text(p);
  select a.id into v_id from albums a
   where (v_spotify is not null and a.spotify_id = v_spotify)
      or (v_apple is not null and a.apple_id = v_apple)
      or (lower(a.title) = lower(v_title) and lower(a.artist) = lower(v_artist) and a.year is not distinct from v_year)
   order by exists (select 1 from weeks w where w.album_id = a.id) desc, a.in_pool desc
   limit 1;
  if v_id is not null then
    -- Fill in whatever the album is missing (country, language, finer genres), never overwriting.
    update albums set
      country = case when country = '' then btrim(coalesce(p->>'country', '')) else country end,
      language = case when language = '' then btrim(coalesce(p->>'language', '')) else language end,
      styles = case when cardinality(styles) = 0 then styles_from(p->'styles') else styles end,
      facts_checked_at = case when p->>'facts_checked' = 'true' then clock() else facts_checked_at end
    where id = v_id and (country = '' or language = '' or cardinality(styles) = 0 or p->>'facts_checked' = 'true');
    return v_id;
  end if;
  insert into albums (title, artist, year, genre, country, language, cover_url, spotify_id, apple_id,
                      track_count, duration_ms, tracks, pitch, suggested_by, in_pool, styles, facts_checked_at)
  values (v_title, v_artist, v_year,
          btrim(coalesce(p->>'genre', '')), btrim(coalesce(p->>'country', '')), btrim(coalesce(p->>'language', '')),
          left(v_cover, 500), v_spotify, v_apple, v_track_count, v_duration,
          case when jsonb_typeof(p->'tracks') = 'array' then p->'tracks' else '[]'::jsonb end,
          '', p_by, false, styles_from(p->'styles'), case when p->>'facts_checked' = 'true' then clock() end)
  returning id into v_id;
  return v_id;
end $$;

-- Every album in the club's records, as the caller may see it, most recent first.
create or replace function public.get_records() returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_member members := require_member();
  v_me uuid := v_member.user_id;
begin
  return coalesce((
    select jsonb_agg(r.j order by r.last_at desc nulls last)
    from (
      select album_json(al) || jsonb_build_object(
          'status', st.status,
          'week', w.id,
          'sealed', st.sealed,
          'unlocked', st.unlocked,
          'added_by_me', coalesce(al.suggested_by = v_me, false),
          'saved', exists (select 1 from saved sv where sv.album_id = al.id and sv.user_id = v_me),
          'listeners', (select coalesce(jsonb_agg(jsonb_build_object('user_id', x.user_id, 'name', m.display_name) order by x.at), '[]'::jsonb)
                          from (select e.user_id, min(e.at) as at from album_entries(al.id) e group by e.user_id) x
                          join members m on m.user_id = x.user_id),
          'mine', (select e.score from album_entries(al.id) e where e.user_id = v_me order by e.kind desc limit 1),
          'scores', case when st.unlocked and not st.sealed then
              (select coalesce(jsonb_agg(x.score order by x.score desc), '[]'::jsonb) from (
                 select distinct on (e.user_id) e.score from album_entries(al.id) e
                  where e.user_id <> v_me order by e.user_id, e.kind desc) x)
            else '[]'::jsonb end,
          'average', case when st.unlocked and not st.sealed then
              (select round(avg(e.score), 1) from album_entries(al.id) e
                where e.kind = case when st.status = 'club' then 'review' else 'listen' end) end
        ) as j,
        greatest((select max(e.at) from album_entries(al.id) e), w.revealed_at,
                 (select sv.created_at from saved sv where sv.album_id = al.id and sv.user_id = v_me)) as last_at
      from albums al
      left join weeks w on w.album_id = al.id
      cross join lateral (select
          case when w.id is not null then 'club' when al.in_pool then 'pool' else 'personal' end as status,
          (w.id is null and al.in_pool) or (w.id is not null and w.revealed_at is null) as sealed,
          exists (select 1 from album_entries(al.id) e where e.user_id = v_me) as unlocked) st
      where (w.id is not null and w.revealed_at is not null)
         or exists (select 1 from listens l where l.album_id = al.id)
         or exists (select 1 from saved sv where sv.album_id = al.id and sv.user_id = v_me)
    ) r
  ), '[]'::jsonb);
end $$;

-- One album's page: its details, your own listen or review, and everyone else's.
create or replace function public.get_album_detail(p_album uuid) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_member members := require_member();
  v_me uuid := v_member.user_id;
  v_album albums;
  v_week weeks;
  v_sealed boolean;
  v_unlocked boolean;
begin
  perform tick();
  select * into v_album from albums where id = p_album;
  if not found then raise exception 'That album isn''t in the records any more.'; end if;
  select * into v_week from weeks where album_id = p_album;
  v_sealed := (v_week.id is null and v_album.in_pool) or (v_week.id is not null and v_week.revealed_at is null);
  v_unlocked := exists (select 1 from album_entries(p_album) e where e.user_id = v_me);
  return album_json(v_album, true) || jsonb_build_object(
    'status', case when v_week.id is not null then 'club' when v_album.in_pool then 'pool' else 'personal' end,
    'sealed', v_sealed,
    'unlocked', v_unlocked,
    'added_by_me', coalesce(v_album.suggested_by = v_me, false),
    'saved', exists (select 1 from saved s where s.album_id = p_album and s.user_id = v_me),
    'week', case when v_week.id is null then null else jsonb_build_object(
        'id', v_week.id, 'starts_at', v_week.starts_at, 'ends_at', v_week.ends_at, 'revealed_at', v_week.revealed_at,
        'average', case when v_unlocked and v_week.revealed_at is not null then
            (select round(avg(r.score), 1) from reviews r where r.week_id = v_week.id and r.submitted_at is not null) end,
        'suggester', case when v_week.revealed_at is not null then
            (select jsonb_build_object('user_id', m.user_id, 'name', m.display_name) from members m where m.user_id = v_album.suggested_by) end,
        'my_review', (select review_json(r) || jsonb_build_object('thread', thread_json(v_week.id, null, r.user_id))
                        from reviews r where r.week_id = v_week.id and r.user_id = v_me)) end,
    'my_listen', (select jsonb_build_object('score', l.score, 'favorite_track', l.favorite_track,
                    'would_relisten', l.would_relisten, 'body', l.body, 'listened_on', l.listened_on, 'updated_at', l.updated_at,
                    'thread', thread_json(null, p_album, v_me))
                    from listens l where l.album_id = p_album and l.user_id = v_me),
    'heard_by', (select coalesce(jsonb_agg(m.display_name order by l.created_at), '[]'::jsonb)
                   from listens l join members m on m.user_id = l.user_id
                  where l.album_id = p_album and l.user_id <> v_me),
    'entries', case when v_sealed then '[]'::jsonb else (
      select coalesce(jsonb_agg(x.j order by x.sort_score desc nulls last, x.at), '[]'::jsonb) from (
        select jsonb_build_object('kind', 'review', 'user_id', r.user_id, 'name', m.display_name,
                 'score', case when v_unlocked then r.score end,
                 'would_relisten', case when v_unlocked then r.would_relisten end,
                 'favorite_track', r.favorite_track, 'body', r.body, 'is_late', r.is_late, 'at', r.submitted_at,
                 'thread', thread_json(v_week.id, null, r.user_id)) as j,
               case when v_unlocked then r.score end as sort_score, r.submitted_at as at
          from reviews r join members m on m.user_id = r.user_id
         where r.week_id = v_week.id and r.submitted_at is not null and r.user_id <> v_me
        union all
        select jsonb_build_object('kind', 'listen', 'user_id', l.user_id, 'name', m.display_name,
                 'score', case when v_unlocked then l.score end,
                 'would_relisten', case when v_unlocked then l.would_relisten end,
                 'favorite_track', l.favorite_track, 'body', l.body, 'heard_before', v_week.id is not null,
                 'listened_on', l.listened_on, 'at', l.updated_at,
                 'thread', thread_json(null, p_album, l.user_id)),
               case when v_unlocked then l.score end, l.updated_at
          from listens l join members m on m.user_id = l.user_id
         where l.album_id = p_album and l.user_id <> v_me) x) end
  );
end $$;

-- Log your own listen of an album (or update it). If it's waiting in the pool, you're marked as
-- having heard it and your listen stays sealed until the club plays it; if you suggested it, you
-- can take it out of the pool instead (p_withdraw).
create or replace function public.log_listen(
  p_album uuid, p jsonb, p_score numeric, p_favorite_track text, p_would_relisten boolean, p_body text,
  p_withdraw boolean default false
) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_member members := require_member();
  v_id uuid := p_album;
  v_album albums;
  v_week int;
  v_score numeric := round(p_score, 1);
  v_now timestamptz := clock();
begin
  perform pg_advisory_xact_lock(hashtext('for-the-record-album'));
  if v_score is null then raise exception 'Add a score.'; end if;
  if v_score < 0 or v_score > 10 then raise exception 'Scores go from 0.0 to 10.0.'; end if;
  if char_length(coalesce(p_body, '')) > 5000 then raise exception 'Keep your review under 5,000 characters.'; end if;
  if v_id is null then v_id := find_or_add_album(coalesce(p, '{}'::jsonb), v_member.user_id); end if;
  select * into v_album from albums where id = v_id;
  if not found then raise exception 'That album isn''t in the records any more.'; end if;
  select id into v_week from weeks where album_id = v_id;
  if v_week is not null then
    raise exception 'That was the club''s album in week %, so add your review to that week instead.', v_week;
  end if;
  if v_album.in_pool then
    if coalesce(p_withdraw, false) then
      if v_album.suggested_by is distinct from v_member.user_id then
        raise exception 'Only whoever suggested it can take it out of the pool.';
      end if;
      update albums set in_pool = false where id = v_id;
      delete from locks where album_id = v_id;
    else
      insert into heard (album_id, user_id) values (v_id, v_member.user_id) on conflict do nothing;
    end if;
  end if;
  insert into listens as l (album_id, user_id, score, favorite_track, would_relisten, body, listened_on, created_at, updated_at)
  values (v_id, v_member.user_id, v_score, left(btrim(coalesce(p_favorite_track, '')), 200), p_would_relisten,
          coalesce(p_body, ''), (v_now at time zone v_member.time_zone)::date, v_now, v_now)
  on conflict (album_id, user_id) do update set
    score = excluded.score,
    favorite_track = excluded.favorite_track,
    would_relisten = excluded.would_relisten,
    body = excluded.body,
    updated_at = excluded.updated_at;
  delete from saved where album_id = v_id and user_id = v_member.user_id;
  return jsonb_build_object('album_id', v_id, 'records', get_records());
end $$;

-- Albums nobody needs any more: not in the pool, never played, no listens, not saved.
create or replace function public.forget_album(p_album uuid) returns void
language sql volatile security definer set search_path = public, pg_temp as $$
  delete from albums a
   where a.id = p_album and not a.in_pool
     and not exists (select 1 from weeks w where w.album_id = a.id)
     and not exists (select 1 from listens l where l.album_id = a.id)
     and not exists (select 1 from saved s where s.album_id = a.id)
     and not exists (select 1 from deleted_listens d where d.album_id = a.id)
$$;

-- Deleting a listen moves it to Recently deleted for 30 days (see restore_listen).
create or replace function public.delete_listen(p_album uuid) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v_member members := require_member();
begin
  perform pg_advisory_xact_lock(hashtext('for-the-record-album'));
  perform trash_listen(p_album, v_member.user_id);
  perform forget_album(p_album);
  return get_records();
end $$;

-- Move a listen to Recently deleted, with the replies and reactions on it (they'd otherwise go
-- with the listen).
create or replace function public.trash_listen(p_album uuid, p_user uuid) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v_listen jsonb;
begin
  select to_jsonb(l) into v_listen from listens l where l.album_id = p_album and l.user_id = p_user;
  if v_listen is null then return; end if;
  insert into deleted_listens (album_id, user_id, listen, replies, reactions, deleted_at)
  values (p_album, p_user, v_listen,
    coalesce((select jsonb_agg(to_jsonb(r) order by r.id) from replies r
               where r.album_id = p_album and r.author = p_user), '[]'::jsonb),
    coalesce((select jsonb_agg(to_jsonb(x) order by x.id) from reactions x
               where x.album_id = p_album and x.author = p_user), '[]'::jsonb),
    clock());
  delete from listens where album_id = p_album and user_id = p_user;
end $$;

-- Bring back one of your deleted listens exactly as it was: its date, score and review, and the
-- replies and reactions on it. Without p_id it's your latest deletion of that album (the Undo
-- button). If you've logged the album again since, the two swap places: the listen you have
-- now moves to Recently deleted.
create or replace function public.restore_listen(p_album uuid, p_id bigint default null) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_member members := require_member();
  v_gone deleted_listens;
begin
  perform pg_advisory_xact_lock(hashtext('for-the-record-album'));
  select * into v_gone from deleted_listens d
   where d.user_id = v_member.user_id and d.album_id = p_album
     and (p_id is null or d.id = p_id)
     and d.deleted_at > clock() - interval '30 days'
   order by d.deleted_at desc, d.id desc
   limit 1;
  if not found then raise exception 'That deleted listen isn''t there any more.'; end if;
  perform trash_listen(v_gone.album_id, v_member.user_id);
  delete from deleted_listens where id = v_gone.id;
  insert into listens select * from jsonb_populate_record(null::listens, v_gone.listen);
  -- Replies and reactions come back too, except from anyone who has since left.
  insert into replies overriding system value
    select r.* from jsonb_populate_recordset(null::replies, v_gone.replies) r
     where exists (select 1 from auth.users u where u.id = r.user_id);
  insert into reactions overriding system value
    select x.* from jsonb_populate_recordset(null::reactions, v_gone.reactions) x
     where exists (select 1 from auth.users u where u.id = x.user_id);
  delete from saved where album_id = v_gone.album_id and user_id = v_member.user_id;
  return get_records();
end $$;

-- Your deleted listens from the last 30 days, newest first. Only you see yours.
create or replace function public.get_deleted_listens() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_member members := require_member();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'id', d.id, 'album_id', d.album_id, 'title', a.title, 'artist', a.artist, 'cover_url', a.cover_url,
        'score', (d.listen->>'score')::numeric, 'deleted_at', d.deleted_at,
        'keep_until', d.deleted_at + interval '30 days',
        'replies', jsonb_array_length(d.replies), 'reactions', jsonb_array_length(d.reactions),
        'logged_again', exists (select 1 from listens l where l.album_id = d.album_id and l.user_id = d.user_id))
      order by d.deleted_at desc, d.id desc)
      from deleted_listens d join albums a on a.id = d.album_id
     where d.user_id = v_member.user_id and d.deleted_at > clock() - interval '30 days'), '[]'::jsonb);
end $$;

-- The timer clears deleted listens after 30 days, then any album nobody needs any more.
create or replace function public.purge_deleted_listens() returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v_albums uuid[];
begin
  with gone as (delete from deleted_listens where deleted_at <= clock() - interval '30 days' returning album_id)
  select array_agg(distinct album_id) into v_albums from gone;
  perform forget_album(a) from unnest(coalesce(v_albums, '{}'::uuid[])) a;
end $$;

-- Save an album to listen to later (or unsave it). Saves are private to you.
create or replace function public.set_saved(p_album uuid, p jsonb, p_saved boolean) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_member members := require_member();
  v_id uuid := p_album;
begin
  if coalesce(p_saved, false) then
    if v_id is null then v_id := find_or_add_album(coalesce(p, '{}'::jsonb), v_member.user_id); end if;
    if not exists (select 1 from albums where id = v_id) then raise exception 'That album isn''t in the records any more.'; end if;
    insert into saved (album_id, user_id) values (v_id, v_member.user_id) on conflict do nothing;
  else
    delete from saved where album_id = v_id and user_id = v_member.user_id;
    perform forget_album(v_id);
  end if;
  return jsonb_build_object('album_id', v_id, 'records', get_records());
end $$;

-- =====================================================================
-- Album details from MusicBrainz
-- =====================================================================
-- The app looks up an album's country, language and finer genres on MusicBrainz (from the phone,
-- see app/js/music.js) and sends them here. Blanks get filled in; nothing anyone typed is overwritten.

create or replace function public.fill_album_facts(p_album uuid, p jsonb) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  perform require_member();
  p := coalesce(p, '{}'::jsonb);
  perform check_album_text(p);
  update albums set
    country = case when country = '' then btrim(coalesce(p->>'country', '')) else country end,
    language = case when language = '' then btrim(coalesce(p->>'language', '')) else language end,
    styles = case when cardinality(styles) = 0 then styles_from(p->'styles') else styles end,
    facts_checked_at = clock()
  where id = p_album;
end $$;

-- Admin: albums still missing a country, language or finer genres, that MusicBrainz hasn't been
-- asked about in the last 30 days.
create or replace function public.albums_missing_facts() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform require_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', a.id, 'title', a.title, 'artist', a.artist, 'year', a.year) order by a.created_at)
      from albums a
     where (a.country = '' or a.language = '' or cardinality(a.styles) = 0)
       and (a.facts_checked_at is null or a.facts_checked_at < clock() - interval '30 days')), '[]'::jsonb);
end $$;

-- =====================================================================
-- Stats
-- =====================================================================
-- The same rule as Records: your own scores always count; anyone else's only for albums you've
-- scored yourself, and never while an album is sealed (waiting in the pool, or this week's before
-- the reveal). Counts like albums, minutes and languages use everything the club can see.

-- How many scores fall in each whole number, 0 to 10 (a 7.9 counts as a 7; only a 10.0 is a 10).
create or replace function public.score_hist(p numeric[]) returns jsonb
language sql immutable set search_path = public, pg_temp as $$
  select jsonb_agg((select count(*) from unnest(p) s where least(floor(s), 10) = b.i) order by b.i)
    from generate_series(0, 10) b(i)
$$;

-- How varied a set of albums is: genres, finer genres, decades, countries and languages, with counts.
create or replace function public.variety_json(p_albums uuid[]) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  with a as (select * from albums where id = any(p_albums))
  select jsonb_build_object(
    'albums', (select count(*) from a),
    'genres', (select coalesce(jsonb_agg(jsonb_build_object('name', x.k, 'n', x.n) order by x.n desc, x.k), '[]'::jsonb)
                 from (select a.genre as k, count(*) as n from a where a.genre <> '' group by a.genre) x),
    'styles', (select coalesce(jsonb_agg(jsonb_build_object('name', x.k, 'n', x.n) order by x.n desc, x.k), '[]'::jsonb)
                 from (select s.k, count(*) as n from a, unnest(a.styles) as s(k) group by s.k
                        order by count(*) desc, s.k limit 12) x),
    'decades', (select coalesce(jsonb_agg(jsonb_build_object('name', x.k, 'n', x.n) order by x.k), '[]'::jsonb)
                 from (select (a.year / 10 * 10)::text || 's' as k, count(*) as n from a where a.year is not null group by 1) x),
    'countries', (select coalesce(jsonb_agg(jsonb_build_object('name', x.k, 'n', x.n) order by x.n desc, x.k), '[]'::jsonb)
                 from (select a.country as k, count(*) as n from a where a.country <> '' group by a.country) x),
    'languages', (select coalesce(jsonb_agg(jsonb_build_object('name', x.k, 'n', x.n) order by x.n desc, x.k), '[]'::jsonb)
                 from (select a.language as k, count(*) as n from a where a.language <> '' group by a.language) x))
$$;

-- Everything on the stats page, for the caller. p_scope 'club' keeps to the club's picks.
create or replace function public.get_stats(p_scope text default 'all') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_member members := require_member();
  v_me uuid := v_member.user_id;
  v_club boolean := coalesce(p_scope, 'all') = 'club';
begin
  if coalesce(p_scope, 'all') not in ('all', 'club') then raise exception 'There''s no stats view called %.', p_scope; end if;
  return (
    with
    -- One score per person per album: their club review if they wrote one, otherwise their listen.
    ent as (
      select distinct on (e.album_id, e.user_id) e.album_id, e.user_id, e.score, e.kind, e.would_relisten, e.at
        from (
          select l.album_id, l.user_id, l.score, 'listen'::text as kind, l.would_relisten, l.updated_at as at
            from listens l
          union all
          select w.album_id, r.user_id, r.score, 'review'::text, r.would_relisten, r.submitted_at
            from reviews r join weeks w on w.id = r.week_id
           where r.submitted_at is not null and r.score is not null and w.revealed_at is not null and w.album_id is not null
        ) e
       order by e.album_id, e.user_id, (e.kind = 'review') desc
    ),
    alb as (
      select a.id, a.title, a.artist, a.cover_url, a.duration_ms, a.track_count, a.language, w.id as week_id,
             (w.id is null and a.in_pool) or (w.id is not null and w.revealed_at is null) as sealed,
             exists (select 1 from ent where ent.album_id = a.id and ent.user_id = v_me) as unlocked
        from albums a left join weeks w on w.album_id = a.id
       where exists (select 1 from ent where ent.album_id = a.id)
    ),
    sc as (
      select ent.*, alb.title, alb.artist, alb.cover_url, alb.duration_ms, alb.track_count, alb.language,
             alb.week_id, alb.sealed, alb.unlocked
        from ent join alb on alb.id = ent.album_id
       where not v_club or alb.week_id is not null
    ),
    mine as (select * from sc where sc.user_id = v_me),
    seen as (select * from sc where sc.user_id = v_me or (sc.unlocked and not sc.sealed)),
    top5 as (select * from mine order by mine.score desc, mine.at desc limit 5),
    -- Club weeks whose scores you can see: revealed, and you've scored the album.
    wk as (
      select w.id as week_id, a.id as album_id, a.title, a.artist, a.cover_url, a.suggested_by,
             avg(r.score) as avg, min(r.score) as lo, max(r.score) as hi, count(*) as n
        from weeks w join albums a on a.id = w.album_id
        join reviews r on r.week_id = w.id and r.submitted_at is not null and r.score is not null
       where w.revealed_at is not null
         and exists (select 1 from ent where ent.album_id = a.id and ent.user_id = v_me)
       group by w.id, a.id
    ),
    best as (select * from wk order by wk.avg desc, wk.week_id desc
              limit greatest(1, least(3, (select count(*) from wk) / 2)))
    select jsonb_build_object(
      'scope', case when v_club then 'club' else 'all' end,
      'scores', jsonb_build_object(
        'n', (select count(*) from seen), 'avg', (select round(avg(seen.score), 1) from seen),
        'hist', score_hist(array(select seen.score from seen)),
        'my_n', (select count(*) from mine), 'my_avg', (select round(avg(mine.score), 1) from mine),
        'my_hist', score_hist(array(select mine.score from mine))),
      'me', (select jsonb_build_object(
        'albums', count(*),
        'club', count(*) filter (where mine.week_id is not null),
        'own', count(*) filter (where mine.week_id is null),
        'minutes', round(coalesce(sum(mine.duration_ms), 0) / 60000.0),
        'tracks', coalesce(sum(mine.track_count), 0),
        'no_length', count(*) filter (where mine.duration_ms is null),
        'relisten_yes', count(*) filter (where mine.would_relisten),
        'relisten_answered', count(*) filter (where mine.would_relisten is not null)) from mine),
      'top', (select coalesce(jsonb_agg(jsonb_build_object('id', t.album_id, 'title', t.title, 'artist', t.artist,
                'cover_url', t.cover_url, 'score', t.score) order by t.score desc, t.at desc), '[]'::jsonb) from top5 t),
      'bottom', (select coalesce(jsonb_agg(jsonb_build_object('id', b.album_id, 'title', b.title, 'artist', b.artist,
                'cover_url', b.cover_url, 'score', b.score) order by b.score, b.at desc), '[]'::jsonb)
                 from (select * from mine where mine.album_id not in (select top5.album_id from top5)
                        order by mine.score, mine.at desc limit 3) b),
      'record', (select jsonb_build_object('weeks', count(*), 'reviewed', count(r.user_id),
                   'late', count(*) filter (where r.is_late))
                   from weeks w left join reviews r on r.week_id = w.id and r.user_id = v_me and r.submitted_at is not null
                  where w.revealed_at is not null and w.album_id is not null and w.ends_at > v_member.joined_at),
      'variety', jsonb_build_object(
        'mine', variety_json(array(select mine.album_id from mine)),
        'club', variety_json(array(select distinct sc.album_id from sc))),
      'members', (select coalesce(jsonb_agg(x.j order by x.shared desc, x.name), '[]'::jsonb) from (
        select m.display_name as name, sh.n as shared, jsonb_build_object(
            'user_id', m.user_id, 'name', m.display_name,
            'albums', (select count(*) from sc where sc.user_id = m.user_id),
            'minutes', (select round(coalesce(sum(sc.duration_ms), 0) / 60000.0) from sc where sc.user_id = m.user_id),
            'languages', (select count(distinct sc.language) from sc
                           where sc.user_id = m.user_id and sc.language not in ('', 'Instrumental', 'Multiple languages')),
            'shared', sh.n, 'their_avg', sh.their_avg, 'my_avg', sh.my_avg,
            'match', case when sh.n >= 3 then greatest(0, round(100 - 10 * sh.gap))::int end,
            'far', (select jsonb_build_object('id', t.album_id, 'title', t.title, 'theirs', t.score, 'mine', y.score)
                      from sc t join mine y on y.album_id = t.album_id
                     where t.user_id = m.user_id and not t.sealed
                     order by abs(t.score - y.score) desc, t.at desc limit 1)) as j
          from members m
          cross join lateral (
            select count(*) as n, round(avg(t.score), 1) as their_avg, round(avg(y.score), 1) as my_avg,
                   avg(abs(t.score - y.score)) as gap
              from sc t join mine y on y.album_id = t.album_id
             where t.user_id = m.user_id and not t.sealed) sh
         where m.user_id <> v_me) x),
      'club', jsonb_build_object(
        'weeks', (select count(*) from wk),
        'best', (select coalesce(jsonb_agg(jsonb_build_object('week', b.week_id, 'id', b.album_id, 'title', b.title,
                   'artist', b.artist, 'cover_url', b.cover_url, 'avg', round(b.avg, 1)) order by b.avg desc, b.week_id desc), '[]'::jsonb)
                   from best b),
        'worst', (select coalesce(jsonb_agg(jsonb_build_object('week', b.week_id, 'id', b.album_id, 'title', b.title,
                   'artist', b.artist, 'cover_url', b.cover_url, 'avg', round(b.avg, 1)) order by b.avg, b.week_id desc), '[]'::jsonb)
                   from (select * from wk where wk.week_id not in (select best.week_id from best)
                          order by wk.avg, wk.week_id desc limit greatest(1, least(3, (select count(*) from wk) / 2))) b),
        'divisive', (select jsonb_build_object('week', d.week_id, 'id', d.album_id, 'title', d.title, 'lo', d.lo, 'hi', d.hi)
                       from wk d where d.n >= 2 order by d.hi - d.lo desc, d.week_id desc limit 1),
        'critics', (select coalesce(jsonb_agg(jsonb_build_object('user_id', c.user_id, 'name', c.name,
                      'diff', round(c.diff, 1), 'weeks', c.n) order by c.diff, c.name), '[]'::jsonb)
                      from (select r.user_id, m.display_name as name, avg(r.score - wk.avg) as diff, count(*) as n
                              from wk join reviews r on r.week_id = wk.week_id and r.submitted_at is not null and r.score is not null
                              join members m on m.user_id = r.user_id
                             group by r.user_id, m.display_name) c),
        'suggesters', (select coalesce(jsonb_agg(jsonb_build_object('user_id', g.user_id, 'name', g.name,
                      'avg', round(g.avg, 1), 'weeks', g.n) order by g.avg desc, g.name), '[]'::jsonb)
                      from (select wk.suggested_by as user_id, m.display_name as name, avg(wk.avg) as avg, count(*) as n
                              from wk join members m on m.user_id = wk.suggested_by
                             group by wk.suggested_by, m.display_name) g))
    )
  );
end $$;

-- =====================================================================
-- Replies and reactions
-- =====================================================================
-- Anyone in the club can reply to a review they can read, and react to it with any emoji (the
-- same emoji again takes it back). Club reviews open up at the reveal; listens stay sealed while
-- their album waits in the pool. Each call sends back that review's replies and reactions.
-- There are no notifications for these: they show up the next time the review is opened.

create or replace function public.check_thread(p_week int, p_album uuid, p_author uuid) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_state text := thread_state(p_week, p_album, p_author);
begin
  if v_state = 'sealed' then
    raise exception 'That review is still sealed. Replies and reactions open once it''s revealed.';
  elsif v_state <> 'open' then
    raise exception 'That review isn''t there any more.';
  end if;
end $$;

create or replace function public.add_reply(p_week int, p_album uuid, p_author uuid, p_body text) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_member members := require_member();
  v_body text := regexp_replace(coalesce(p_body, ''), '^\s+|\s+$', '', 'g');
begin
  perform tick();
  if v_body = '' then raise exception 'Write something first.'; end if;
  if char_length(v_body) > 1000 then raise exception 'Keep replies to 1,000 characters or fewer.'; end if;
  perform check_thread(p_week, p_album, p_author);
  insert into replies (week_id, album_id, author, user_id, body, created_at)
  values (p_week, p_album, p_author, v_member.user_id, v_body, clock());
  return thread_json(p_week, p_album, p_author);
end $$;

-- You can delete your own replies.
create or replace function public.delete_reply(p_id bigint) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_member members := require_member();
  v_reply replies;
begin
  select * into v_reply from replies where id = p_id;
  if not found then raise exception 'That reply is already gone.'; end if;
  if v_reply.user_id <> v_member.user_id then raise exception 'You can only delete your own replies.'; end if;
  delete from replies where id = p_id;
  return thread_json(v_reply.week_id, v_reply.album_id, v_reply.author);
end $$;

-- React with an emoji, or take that reaction back. Any single emoji works; the app checks it's
-- an emoji, and this only makes sure it's short, has no spaces and isn't plain text.
create or replace function public.toggle_reaction(p_week int, p_album uuid, p_author uuid, p_emoji text) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_member members := require_member();
  v_emoji text := coalesce(p_emoji, '');
begin
  perform tick();
  if v_emoji = '' or char_length(v_emoji) > 16 or v_emoji ~ '[\x01-\x20\x7f]' or v_emoji !~ '[^\x01-\x7f]' then
    raise exception 'Pick one emoji to react with.';
  end if;
  perform check_thread(p_week, p_album, p_author);
  delete from reactions x
   where x.author = p_author and x.user_id = v_member.user_id and x.emoji = v_emoji
     and x.week_id is not distinct from p_week and x.album_id is not distinct from p_album;
  if not found then
    insert into reactions (week_id, album_id, author, user_id, emoji, created_at)
    values (p_week, p_album, p_author, v_member.user_id, v_emoji, clock())
    on conflict do nothing;
  end if;
  return thread_json(p_week, p_album, p_author);
end $$;

-- =====================================================================
-- Spotify links, found automatically (optional)
-- =====================================================================
-- Once the club's Spotify app keys are saved in Supabase Vault as spotify_client_id and
-- spotify_client_secret (see SETUP.md), members' phones can search Spotify for an album
-- through spotify_albums(). The keys never leave the database; phones only get results.

do $http$
begin
  create extension if not exists http with schema extensions;
exception when others then
  raise notice 'Skipped the http extension (%). Spotify links won''t be found automatically.', sqlerrm;
end
$http$;

-- Spotify's access token, kept for the hour it lasts.
create table if not exists public.spotify_token (
  id int primary key default 1 check (id = 1),
  token text not null,
  expires_at timestamptz not null
);

-- True once the http extension is on and both keys are saved.
create or replace function public.spotify_ready() returns boolean
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from pg_extension where extname = 'http') or to_regclass('vault.decrypted_secrets') is null then
    return false;
  end if;
  return (select count(distinct name) = 2 from vault.decrypted_secrets
           where name in ('spotify_client_id', 'spotify_client_secret') and coalesce(decrypted_secret, '') <> '');
end $$;

create or replace function public.spotify_access_token() returns text
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_token text;
  v_id text;
  v_secret text;
  v_status int;
  v_content text;
begin
  select token into v_token from spotify_token where id = 1 and expires_at > now() + interval '1 minute';
  if v_token is not null then return v_token; end if;
  if not spotify_ready() then raise exception 'Spotify isn''t connected yet.'; end if;
  select btrim(decrypted_secret) into v_id from vault.decrypted_secrets where name = 'spotify_client_id' limit 1;
  select btrim(decrypted_secret) into v_secret from vault.decrypted_secrets where name = 'spotify_client_secret' limit 1;
  perform set_config('http.timeout_msec', '8000', true);
  select r.status, r.content into v_status, v_content
    from extensions.http((
      'POST', 'https://accounts.spotify.com/api/token',
      array[extensions.http_header('Authorization',
        'Basic ' || replace(encode(convert_to(v_id || ':' || v_secret, 'UTF8'), 'base64'), E'\n', ''))],
      'application/x-www-form-urlencoded',
      'grant_type=client_credentials')::extensions.http_request) r;
  if v_status is distinct from 200 then
    raise exception 'Spotify didn''t accept the club''s app keys (status %). Check them in Supabase Vault.', v_status;
  end if;
  v_token := v_content::jsonb->>'access_token';
  insert into spotify_token (id, token, expires_at)
  values (1, v_token, now() + make_interval(secs => coalesce((v_content::jsonb->>'expires_in')::int, 3600)))
  on conflict (id) do update set token = excluded.token, expires_at = excluded.expires_at;
  return v_token;
end $$;

-- Search Spotify's albums. Members only. Returns up to 10 albums: id, name, artists, and so on.
create or replace function public.spotify_albums(p_query text) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_member members := require_member();
  v_q text := left(btrim(coalesce(p_query, '')), 200);
  v_status int;
  v_content text;
  v_try int := 0;
begin
  if v_q = '' then return '[]'::jsonb; end if;
  if not spotify_ready() then raise exception 'Spotify isn''t connected yet.'; end if;
  loop
    v_try := v_try + 1;
    perform set_config('http.timeout_msec', '8000', true);
    select r.status, r.content into v_status, v_content
      from extensions.http((
        'GET', 'https://api.spotify.com/v1/search?type=album&limit=10&q=' || extensions.urlencode(v_q::varchar),
        array[extensions.http_header('Authorization', 'Bearer ' || spotify_access_token())],
        null, null)::extensions.http_request) r;
    exit when v_status is distinct from 401 or v_try >= 2;
    delete from spotify_token; -- the saved token stopped working early: get a new one and try once more
  end loop;
  if v_status = 429 then raise exception 'Spotify is busy. Try again in a minute.'; end if;
  if v_status is distinct from 200 then raise exception 'Spotify didn''t answer the search (status %).', v_status; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'id', a->>'id',
        'name', a->>'name',
        'type', a->>'album_type',
        'artists', (select coalesce(jsonb_agg(x->>'name'), '[]'::jsonb) from jsonb_array_elements(coalesce(a->'artists', '[]'::jsonb)) x),
        'release_date', a->>'release_date',
        'total_tracks', (a->>'total_tracks')::int,
        'image', a->'images'->0->>'url'))
      from jsonb_array_elements(coalesce(v_content::jsonb->'albums'->'items', '[]'::jsonb)) a
     where jsonb_typeof(a) = 'object' and coalesce(a->>'id', '') ~ '^[A-Za-z0-9]{22}$'), '[]'::jsonb);
end $$;

-- =====================================================================
-- Phone notifications
-- =====================================================================
-- The database decides what to send and when, and puts it in push_outbox. The Edge Function
-- "notify" (supabase/functions/notify) does the sending: the database pokes it through pg_net
-- whenever something is due, and the 5-minute timer pokes it too. Nothing goes out between
-- midnight and 8 AM in the member's own time zone (it waits until 8).

-- When a notification may go out: now, or 8 AM if it's the middle of the night where they are.
create or replace function public.push_time(p_tz text, p_at timestamptz) returns timestamptz
language sql stable set search_path = public, pg_temp as $$
  select case when extract(hour from (p_at at time zone p_tz)) < 8
    then ((p_at at time zone p_tz)::date + time '08:00') at time zone p_tz
    else p_at end
$$;

-- The last call: 10 AM in the member's time zone, on the last day before the deadline.
create or replace function public.last_call_at(p_tz text, p_deadline timestamptz) returns timestamptz
language sql stable set search_path = public, pg_temp as $$
  select case when ((p_deadline at time zone p_tz)::date + time '10:00') at time zone p_tz < p_deadline
    then ((p_deadline at time zone p_tz)::date + time '10:00') at time zone p_tz
    else ((p_deadline at time zone p_tz)::date - 1 + time '10:00') at time zone p_tz end
$$;

-- Queue one notification for one member, if they have notifications on.
create or replace function public.enqueue_push(p_member public.members, p_kind text, p_week int,
                                               p_title text, p_body text, p_url text) returns void
language sql volatile security definer set search_path = public, pg_temp as $$
  insert into push_outbox (user_id, kind, week_id, title, body, url, send_after, created_at)
  select p_member.user_id, p_kind, p_week, left(p_title, 120), left(p_body, 300), p_url,
         push_time(p_member.time_zone, clock()), clock()
   where exists (select 1 from push_subscriptions s where s.user_id = p_member.user_id)
  on conflict (user_id, kind, week_id) do nothing
$$;

-- Ask the sender to run, if anything is due. Never lets a hiccup break whatever called it.
create or replace function public.kick_push() returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v_url text;
begin
  select push_url into v_url from club where id = 1;
  if v_url is null or not exists (select 1 from pg_extension where extname = 'pg_net') then return; end if;
  if not exists (select 1 from push_outbox where sent_at is null and send_after <= clock()) then return; end if;
  perform net.http_post(url := v_url, body := '{}'::jsonb,
                        headers := '{"Content-Type": "application/json"}'::jsonb, timeout_milliseconds := 10000);
exception when others then
  raise notice 'Couldn''t ask the notification sender to run: %', sqlerrm;
end $$;

-- Sunday's changeover: the new album (and, if the deadline just revealed last week, that too).
-- A week with no album still gets "the reviews are out".
create or replace function public.notify_changeover(p_opened int, p_revealed int) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_week weeks;
  v_album albums;
  v_prev_title text;
  v_m members;
begin
  if p_revealed is not null then
    select a.title into v_prev_title from weeks w join albums a on a.id = w.album_id where w.id = p_revealed;
  end if;
  if p_opened is not null then
    select * into v_week from weeks where id = p_opened;
    if v_week.album_id is not null then
      select * into v_album from albums where id = v_week.album_id;
      for v_m in select * from members loop
        perform enqueue_push(v_m, 'album', p_opened, 'New album: ' || v_album.title,
          v_album.artist || '. Reviews are due ' || to_char(v_week.ends_at at time zone v_m.time_zone, 'FMDay "at" FMHH12:MI AM') || '.'
            || case when v_prev_title is not null then ' Last week’s reviews are out too.' else '' end,
          './#week');
      end loop;
      perform kick_push();
      return;
    end if;
  end if;
  if v_prev_title is not null then
    for v_m in select * from members loop
      perform enqueue_push(v_m, 'reveal', p_revealed, 'The reviews are out', 'See how ' || v_prev_title || ' scored.', './#week');
    end loop;
    perform kick_push();
  end if;
end $$;

-- Everyone's in early: tell the others (the last one in already knows).
create or replace function public.notify_reveal(p_week int, p_except uuid) returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_title text;
  v_m members;
begin
  select a.title into v_title from weeks w join albums a on a.id = w.album_id where w.id = p_week;
  for v_m in select * from members where user_id is distinct from p_except loop
    perform enqueue_push(v_m, 'reveal', p_week, 'Everyone’s in',
      'The reviews for ' || v_title || ' are out. See how it scored.', './#week');
  end loop;
  perform kick_push();
end $$;

-- Last calls, for members whose review isn't in yet. The 5-minute timer runs this.
create or replace function public.queue_last_calls() returns void
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_now timestamptz := clock();
  v_week weeks;
  v_album albums;
  v_m members;
begin
  select * into v_week from weeks
   where starts_at <= v_now and ends_at > v_now and revealed_at is null and album_id is not null
   order by id desc limit 1;
  if not found then return; end if;
  select * into v_album from albums where id = v_week.album_id;
  for v_m in
    select m.* from members m
     where v_now >= last_call_at(m.time_zone, v_week.ends_at)
       and not exists (select 1 from reviews r where r.week_id = v_week.id and r.user_id = m.user_id and r.submitted_at is not null)
  loop
    perform enqueue_push(v_m, 'last_call', v_week.id, 'Last call: ' || v_album.title,
      'Your review is due ' || to_char(v_week.ends_at at time zone v_m.time_zone, 'FMDay "at" FMHH12:MI AM')
        || '. Nobody sees it until the reveal.', './#week');
  end loop;
  perform kick_push();
end $$;

-- A phone turned notifications on (or is checking in). The admin's phone also says where the sender lives.
create or replace function public.save_push_subscription(p jsonb, p_sender_url text default null) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_member members := require_member();
  v_endpoint text := btrim(coalesce(p->>'endpoint', ''));
  v_p256dh text := btrim(coalesce(p->>'p256dh', ''));
  v_auth text := btrim(coalesce(p->>'auth', ''));
begin
  if v_endpoint !~ '^https://' or char_length(v_endpoint) > 1000 then
    raise exception 'That notification address doesn''t look right.';
  end if;
  if v_p256dh !~ '^[A-Za-z0-9_=-]{80,100}$' or v_auth !~ '^[A-Za-z0-9_=-]{16,32}$' then
    raise exception 'That notification key doesn''t look right.';
  end if;
  insert into push_subscriptions (endpoint, user_id, p256dh, auth, user_agent, created_at)
  values (v_endpoint, v_member.user_id, v_p256dh, v_auth, left(coalesce(p->>'user_agent', ''), 300), clock())
  on conflict (endpoint) do update set
    user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent;
  if v_member.is_admin and p_sender_url ~ '^https://[a-z0-9]+\.supabase\.co/functions/v1/notify$' then
    update club set push_url = p_sender_url where id = 1;
  end if;
  return jsonb_build_object('ok', true, 'sender', (select push_url is not null from club where id = 1));
end $$;

create or replace function public.delete_push_subscription(p_endpoint text) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v_member members := require_member();
begin
  delete from push_subscriptions where endpoint = p_endpoint and user_id = v_member.user_id;
  return jsonb_build_object('ok', true);
end $$;

-- "Send me a test": goes out right away, quiet hours or not.
create or replace function public.send_test_push() returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare v_member members := require_member();
begin
  if not exists (select 1 from push_subscriptions where user_id = v_member.user_id) then
    raise exception 'Turn on notifications on this phone first.';
  end if;
  if exists (select 1 from push_outbox where user_id = v_member.user_id and kind = 'test'
                                          and created_at > clock() - interval '20 seconds') then
    raise exception 'One test at a time: try again in a few seconds.';
  end if;
  insert into push_outbox (user_id, kind, week_id, title, body, url, send_after, created_at)
  values (v_member.user_id, 'test', null, 'For the Record', 'Notifications work on this phone.', './', clock(), clock());
  perform kick_push();
  return jsonb_build_object('ok', true, 'sender', (select push_url is not null from club where id = 1));
end $$;

-- For the sender only: notifications that are due, one row per phone. Each is handed out once;
-- if the sender doesn't report back within 2 minutes, it's tried again (up to 3 times).
create or replace function public.push_claim(p_limit int default 100) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_now timestamptz := clock();
  v_ids bigint[];
begin
  delete from push_outbox where sent_at < v_now - interval '30 days';
  update push_outbox o set sent_at = v_now
   where o.sent_at is null and not exists (select 1 from push_subscriptions s where s.user_id = o.user_id);
  select array_agg(x.id) into v_ids from (
    select id from push_outbox
     where sent_at is null and send_after <= v_now and attempts < 3
       and (claimed_at is null or claimed_at < v_now - interval '2 minutes')
     order by id
     limit greatest(coalesce(p_limit, 100), 1)
     for update skip locked) x;
  if v_ids is null then return '[]'::jsonb; end if;
  update push_outbox set attempts = attempts + 1, claimed_at = v_now where id = any(v_ids);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'id', o.id, 'kind', o.kind, 'title', o.title, 'body', o.body, 'url', o.url,
        'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth) order by o.id)
      from push_outbox o join push_subscriptions s on s.user_id = o.user_id
     where o.id = any(v_ids)), '[]'::jsonb);
end $$;

-- For the sender only: what went out, and phones that are gone for good.
create or replace function public.push_done(p_sent bigint[], p_gone text[], p_ok text[]) returns void
language sql volatile security definer set search_path = public, pg_temp as $$
  update push_outbox set sent_at = clock() where id = any(coalesce(p_sent, '{}'::bigint[]));
  delete from push_subscriptions where endpoint = any(coalesce(p_gone, '{}'::text[]));
  update push_subscriptions set last_ok_at = clock() where endpoint = any(coalesce(p_ok, '{}'::text[]));
$$;

-- =====================================================================
-- Staying awake: Supabase pauses a free project after a week with too little database activity.
-- =====================================================================

-- A GitHub workflow (.github/workflows/check-in.yml) calls this every few hours, so a quiet week,
-- over a holiday break say, never puts the app to sleep. Anyone may call it: all it does is count.
create or replace function public.check_in() returns void
language sql volatile security definer set search_path = public, pg_temp as $$
  insert into check_ins as c (id, last_at, total) values (1, now(), 1)
  on conflict (id) do update set last_at = now(), total = c.total + 1;
$$;

-- =====================================================================
-- Permissions: no direct table access; the app may only call the functions above.
-- =====================================================================

alter table public.club enable row level security;
alter table public.members enable row level security;
alter table public.albums enable row level security;
alter table public.weeks enable row level security;
alter table public.locks enable row level security;
alter table public.paused_weeks enable row level security;
alter table public.heard enable row level security;
alter table public.reviews enable row level security;
alter table public.spotify_token enable row level security;
alter table public.listens enable row level security;
alter table public.saved enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.push_outbox enable row level security;
alter table public.replies enable row level security;
alter table public.reactions enable row level security;
alter table public.deleted_listens enable row level security;
alter table public.check_ins enable row level security;

revoke all on table public.club, public.members, public.albums, public.weeks, public.locks,
  public.paused_weeks, public.heard, public.reviews, public.spotify_token, public.listens, public.saved,
  public.push_subscriptions, public.push_outbox, public.replies, public.reactions,
  public.deleted_listens, public.check_ins
  from anon, authenticated;

revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function
  public.get_state(),
  public.tick(),
  public.join_club(text, text),
  public.suggest_album(jsonb),
  public.update_album(uuid, jsonb),
  public.remove_album(uuid),
  public.set_heard(uuid, boolean),
  public.lock_album(uuid, date),
  public.cancel_lock(),
  public.save_review(int, numeric, text, boolean, text, boolean),
  public.admin_redraw(),
  public.admin_set_paused(date, boolean),
  public.spotify_albums(text),
  public.get_records(),
  public.get_album_detail(uuid),
  public.get_stats(text),
  public.fill_album_facts(uuid, jsonb),
  public.albums_missing_facts(),
  public.log_listen(uuid, jsonb, numeric, text, boolean, text, boolean),
  public.delete_listen(uuid),
  public.restore_listen(uuid, bigint),
  public.get_deleted_listens(),
  public.set_saved(uuid, jsonb, boolean),
  public.save_push_subscription(jsonb, text),
  public.delete_push_subscription(text),
  public.send_test_push(),
  public.add_reply(int, uuid, uuid, text),
  public.delete_reply(bigint),
  public.toggle_reaction(int, uuid, uuid, text)
to authenticated;

-- The check-in workflow calls in with just the publishable key, without signing in.
grant execute on function public.check_in() to anon, authenticated;

-- Only the notification sender (signed in with the project's service key) may claim notifications.
grant execute on function public.push_claim(int), public.push_done(bigint[], text[], text[]) to service_role;

-- =====================================================================
-- Timer: change weeks on time even when nobody has the app open.
-- =====================================================================

do $timer$
begin
  create extension if not exists pg_cron with schema pg_catalog;
  perform cron.schedule('for-the-record-tick', '*/5 * * * *',
    'select public.tick(); select public.queue_last_calls(); select public.kick_push(); select public.purge_deleted_listens();');
exception when others then
  raise notice 'Skipped the 5-minute timer (%). Weeks will still change whenever someone opens the app.', sqlerrm;
end
$timer$;

-- pg_net lets the database call the notification sender over the web.
do $net$
begin
  create extension if not exists pg_net with schema extensions;
exception when others then
  raise notice 'Skipped pg_net (%). Notifications will wait for the sender to be called some other way.', sqlerrm;
end
$net$;
