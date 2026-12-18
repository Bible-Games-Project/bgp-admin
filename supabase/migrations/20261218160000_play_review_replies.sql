-- The replies the console sent to Google Play reviews (src/lib/reviews.server.ts). Google's
-- API lists only the last week and its monthly exports take a day or more to show a new
-- reply, so without these a review older than a week looks unanswered right after the
-- console answered it. Only the last month is read back.
CREATE TABLE public.play_review_replies (
  review_id text PRIMARY KEY,
  package_name text NOT NULL,
  reply_text text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX play_review_replies_package ON public.play_review_replies (package_name, sent_at);

-- New tables in public are open to anon and authenticated by default here: only the server
-- reads and writes this one, with the service role.
REVOKE ALL ON public.play_review_replies FROM anon, authenticated;
GRANT ALL ON public.play_review_replies TO service_role;
ALTER TABLE public.play_review_replies ENABLE ROW LEVEL SECURITY;
