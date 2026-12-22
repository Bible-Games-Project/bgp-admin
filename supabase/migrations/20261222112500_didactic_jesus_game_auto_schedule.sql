-- Didactic Jesus Game (repo didactic-jesus-game-android): its weekly reels are scheduled without
-- asking, so turn on «Schedule them too» for it, as for Eden to Heaven. The other games keep the
-- default (off). The switch on the Videos page can turn it off again at any time.
INSERT INTO public.video_settings (app_id, auto_schedule)
SELECT id, true FROM public.apps WHERE github_repo = 'didactic-jesus-game-android'
ON CONFLICT (app_id) DO UPDATE SET auto_schedule = true, updated_at = now();

-- Says in the deploy log which games it reached.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT a.name, s.auto_schedule, s.weekly_reels
    FROM public.apps a JOIN public.video_settings s ON s.app_id = a.id
    WHERE a.github_repo = 'didactic-jesus-game-android'
  LOOP
    RAISE NOTICE 'video_settings %: auto_schedule=%, weekly_reels=%', r.name, r.auto_schedule, r.weekly_reels;
  END LOOP;
END $$;
