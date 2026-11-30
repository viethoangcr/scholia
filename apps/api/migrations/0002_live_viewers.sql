-- Number of live WebSocket viewers, maintained by ArtifactCoordinator on 0 <-> 1 transitions only.
-- Lets the stateless Worker skip waking the Durable Object for comment push when nobody is watching (spec §4.1).
ALTER TABLE artifacts ADD COLUMN live_viewers INTEGER NOT NULL DEFAULT 0;
