-- Guma: how big each piece on a plate really is (Chach, 22 Dec 2026).
--
-- Read from the outline in the plate's own file, once, and kept here: the
-- file is tens of megabytes, too much to open each time a project is.
--
-- JSON, a list of sizes in millimetres ([] when the file gives none). Null
-- is "not looked at yet"; the project page fills it in.
alter table slice_sections add column sizes text;
