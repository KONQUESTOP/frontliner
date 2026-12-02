-- The battle pass is 50 levels of 1,000 XP (was 100), with 300 XP per game
-- and 500 per win (FrontlinerRewards.BP_MAX_LEVEL / BP_XP_PER_GAME /
-- BP_XP_PER_WIN). Season 1 was created with max_level 100; the edge already
-- reads anything above BP_MAX_LEVEL as 50 (FrontlinerRewards.passMaxLevel),
-- this makes the row agree. Total XP (bp_progress.xp) is unchanged, so every
-- player keeps their level (no one had passed level 27 on 2026-12-02).
--
-- (0023 is reserved by a paused migration.)

UPDATE seasons SET max_level = 50 WHERE id = 1;
