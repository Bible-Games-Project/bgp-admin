-- The Videos page's "All" view (src/lib/videos.ts): one conversation about every game's and
-- brand's videos, shared by the team. It is a chat of kind 'video' without a game.
ALTER TABLE public.agent_chats DROP CONSTRAINT IF EXISTS agent_chats_kind_fields;
ALTER TABLE public.agent_chats
  ADD CONSTRAINT agent_chats_kind_fields CHECK (
    (kind = 'build' AND app_id IS NOT NULL)
    OR kind = 'video'
    OR (kind IN ('assistant', 'translate') AND user_id IS NOT NULL)
  );

-- One open at a time (the index per game doesn't count the ones without a game).
CREATE UNIQUE INDEX agent_chats_one_all_videos
  ON public.agent_chats (kind) WHERE kind = 'video' AND app_id IS NULL AND archived_at IS NULL;
