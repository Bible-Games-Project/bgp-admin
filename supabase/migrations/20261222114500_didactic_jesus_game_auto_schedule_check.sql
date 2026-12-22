-- Same change as 20261222112500, whatever the case of the repo name, and it fails (changing
-- nothing) if no web game in the console has that repo: the deploy log doesn't show how many
-- rows a migration reached.
DO $$
DECLARE reached integer;
BEGIN
  INSERT INTO public.video_settings (app_id, auto_schedule)
  SELECT id, true FROM public.apps
  WHERE lower(github_repo) = 'didactic-jesus-game-android' AND github_owner IS NOT NULL
  ON CONFLICT (app_id) DO UPDATE SET auto_schedule = true, updated_at = now();
  GET DIAGNOSTICS reached = ROW_COUNT;
  IF reached <> 1 THEN
    RAISE EXCEPTION 'expected one game with repo didactic-jesus-game-android, found %', reached;
  END IF;
END $$;
