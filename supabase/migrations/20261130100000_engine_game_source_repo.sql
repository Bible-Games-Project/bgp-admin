-- Games made with another engine (github_repo is null, see src/lib/app-kind.ts) can still
-- be edited from the Build chat when their engine keeps the project as plain files the
-- browser runs as they are. RPG Maker MZ does: JavaScript plus JSON maps and events, and
-- index.html plays it. source_owner/source_repo is that project's repository and engine
-- says which engine it is. The console still doesn't build or upload these games to the
-- stores (that stays by hand), so github_owner/github_repo stay null and nothing that acts
-- on web games (Capacitor, deploys, addons) sees them.
alter table public.apps
  add column if not exists source_owner text,
  add column if not exists source_repo text,
  add column if not exists engine text;

alter table public.apps
  drop constraint if exists apps_engine_check;
alter table public.apps
  add constraint apps_engine_check check (engine is null or engine in ('rpgmaker'));

-- Didactic Jesus Game (the full, paid version) is RPG Maker MZ, and its editor project is
-- biblegamesproject/didactic-jesus-game (the demo repo is an encrypted export: not editable).
update public.apps
  set source_owner = 'biblegamesproject',
      source_repo = 'didactic-jesus-game',
      engine = 'rpgmaker'
  where bundle_id = 'com.biblegamesproject.didacticjesusgame.pro'
    and github_repo is null
    and source_repo is null;
