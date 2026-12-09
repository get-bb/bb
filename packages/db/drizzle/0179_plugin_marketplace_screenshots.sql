CREATE TABLE IF NOT EXISTS `plugin_marketplace_screenshots` (
	`marketplace_name` text NOT NULL,
	`entry_id` text NOT NULL,
	`position` integer NOT NULL,
	`source_url` text NOT NULL,
	`content_type` text NOT NULL,
	`content_hash` text NOT NULL,
	`bytes` blob NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`marketplace_name`, `entry_id`, `position`)
);
--> statement-breakpoint
UPDATE `plugin_marketplaces` SET `source_git_commit` = NULL WHERE `source_git_commit` IS NOT NULL;
