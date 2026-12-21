CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT,
  letterboxd_username TEXT,
  letterboxd_last_synced_at TIMESTAMPTZ,
  preferred_country_code TEXT NOT NULL DEFAULT 'ES',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_normalized
  ON users (LOWER(TRIM(email)));

CREATE TABLE IF NOT EXISTS user_sessions (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_user_sessions_expires_at ON user_sessions(expires_at);

CREATE TABLE IF NOT EXISTS movies (
  id UUID PRIMARY KEY,
  tmdb_id INTEGER UNIQUE,
  imdb_id TEXT UNIQUE,
  title TEXT NOT NULL,
  original_title TEXT NOT NULL,
  original_language TEXT NOT NULL DEFAULT 'en',
  available_languages JSONB NOT NULL DEFAULT '{"audio":[],"subtitles":[]}'::jsonb,
  year INTEGER,
  runtime INTEGER,
  synopsis TEXT,
  genres TEXT[] NOT NULL DEFAULT '{}',
  director TEXT,
  "cast" TEXT[] NOT NULL DEFAULT '{}',
  poster_url TEXT,
  backdrop_url TEXT,
  tmdb_rating NUMERIC(3,1),
  imdb_rating NUMERIC(3,1),
  tmdb_vote_count INTEGER NOT NULL DEFAULT 0,
  popularity NUMERIC(10,2) NOT NULL DEFAULT 0,
  last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_movies_original_language ON movies(original_language);
CREATE INDEX IF NOT EXISTS idx_movies_year ON movies(year);
CREATE INDEX IF NOT EXISTS idx_movies_title_lower ON movies(LOWER(title));
CREATE INDEX IF NOT EXISTS idx_movies_original_title_lower ON movies(LOWER(original_title));

CREATE TABLE IF NOT EXISTS streaming_platforms (
  id UUID PRIMARY KEY,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  tmdb_provider_id INTEGER,
  logo_url TEXT,
  brand_color TEXT,
  country_code TEXT NOT NULL DEFAULT 'ES',
  UNIQUE (slug, country_code)
);

CREATE INDEX IF NOT EXISTS idx_streaming_platforms_country ON streaming_platforms(country_code);

CREATE TABLE IF NOT EXISTS movie_availability (
  id UUID PRIMARY KEY,
  movie_id UUID NOT NULL REFERENCES movies(id) ON DELETE CASCADE,
  platform_id UUID NOT NULL REFERENCES streaming_platforms(id) ON DELETE CASCADE,
  country_code TEXT NOT NULL DEFAULT 'ES',
  availability_type TEXT NOT NULL CHECK (availability_type IN ('subscription', 'rent', 'buy')),
  deep_link TEXT,
  audio_languages TEXT[] NOT NULL DEFAULT '{}',
  subtitle_languages TEXT[] NOT NULL DEFAULT '{}',
  source TEXT NOT NULL DEFAULT 'seed',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (movie_id, platform_id, country_code, availability_type)
);

CREATE INDEX IF NOT EXISTS idx_movie_availability_lookup
  ON movie_availability(country_code, availability_type, platform_id, movie_id);

CREATE TABLE IF NOT EXISTS user_watched_movies (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  movie_id UUID NOT NULL REFERENCES movies(id) ON DELETE CASCADE,
  rating_1_to_10 SMALLINT CHECK (rating_1_to_10 BETWEEN 1 AND 10),
  watched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  source TEXT NOT NULL CHECK (source IN ('letterboxd', 'manual', 'recommendation')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, movie_id)
);

CREATE INDEX IF NOT EXISTS idx_user_watched_user_date
  ON user_watched_movies(user_id, watched_at DESC);

CREATE TABLE IF NOT EXISTS user_platforms (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform_id UUID NOT NULL REFERENCES streaming_platforms(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, platform_id)
);

CREATE TABLE IF NOT EXISTS recommendation_feedback (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  movie_id UUID NOT NULL REFERENCES movies(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('watched', 'skipped', 'not_interested')),
  rating SMALLINT CHECK (rating BETWEEN 1 AND 10),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, movie_id)
);

CREATE INDEX IF NOT EXISTS idx_recommendation_feedback_user_status
  ON recommendation_feedback(user_id, status);

CREATE TABLE IF NOT EXISTS source_sync_cache (
  cache_key TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('tmdb', 'imdb', 'justwatch', 'letterboxd')),
  payload JSONB,
  status TEXT NOT NULL DEFAULT 'ok',
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_source_sync_cache_expires ON source_sync_cache(expires_at);
