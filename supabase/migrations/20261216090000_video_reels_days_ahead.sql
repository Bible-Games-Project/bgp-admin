-- Weekly reels (src/lib/video-reels.ts): each game picks how many days ahead its reels are kept
-- ready, and the night of the week the console checks and asks Claude for the missing ones.
-- The defaults keep what it did before: every Sunday night, the next seven days.
ALTER TABLE public.video_settings
  ADD COLUMN days_ahead smallint NOT NULL DEFAULT 7,
  -- 0 is Sunday, as JavaScript's getUTCDay().
  ADD COLUMN check_weekday smallint NOT NULL DEFAULT 0,
  ADD CONSTRAINT video_settings_days_ahead_range CHECK (days_ahead BETWEEN 7 AND 28),
  ADD CONSTRAINT video_settings_check_weekday_range CHECK (check_weekday BETWEEN 0 AND 6);
