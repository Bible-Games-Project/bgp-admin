-- Chats take videos too (MP4, MOV, M4V, WebM) of up to 50 MB, the most a file can be on
-- Supabase's free plan; other files stay at 20 MB, checked by the console
-- (src/lib/agent.ts, attachmentProblem). The browser now uploads straight to the bucket
-- through a signed upload link the console makes, so the bucket's own limit is the one
-- that holds.
UPDATE storage.buckets
SET file_size_limit = 52428800
WHERE id = 'agent-attachments';
