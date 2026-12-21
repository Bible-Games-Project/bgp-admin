-- Eden to Heaven (repo bible-rpg) asked for its weekly reels to be scheduled without asking:
-- turn on «Schedule them too» for it. The other games keep the default (off). The switch on
-- the Videos page can turn it off again at any time.
INSERT INTO public.video_settings (app_id, auto_schedule)
SELECT id, true FROM public.apps WHERE github_repo = 'bible-rpg'
ON CONFLICT (app_id) DO UPDATE SET auto_schedule = true, updated_at = now();
