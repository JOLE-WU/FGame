-- Track whether a library game also has an App Store release, so the library
-- can show an "iOS" tag. Cached per normalized title next to the Steam review
-- percentage: hits live 180 days, checked-but-not-found entries 30 days.
ALTER TABLE `steam_ratings` ADD COLUMN `ios_app_id` text;
ALTER TABLE `steam_ratings` ADD COLUMN `ios_name` text;
ALTER TABLE `steam_ratings` ADD COLUMN `ios_checked_at` integer;
