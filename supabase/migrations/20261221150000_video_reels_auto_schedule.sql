-- Weekly reels (src/lib/video-reels.ts): a web game can have its Build chat schedule the reels it
-- makes, for their days, with the repo's own publishing tool and without asking. Off by default:
-- then the brief makes the videos and schedules nothing, as before.
ALTER TABLE public.video_settings
  ADD COLUMN auto_schedule boolean NOT NULL DEFAULT false;
