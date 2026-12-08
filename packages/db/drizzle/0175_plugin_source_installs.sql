CREATE TABLE `plugin_source_installs` (
	`plugin_id` text PRIMARY KEY NOT NULL,
	`source_id` text NOT NULL,
	`source_name` text NOT NULL,
	`installed_by` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`plugin_id`) REFERENCES `plugins`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `user_plugin_choices` (
	`plugin_id` text PRIMARY KEY NOT NULL,
	`removed_at` integer,
	`enabled` integer,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `plugin_source_installs` (`plugin_id`, `source_id`, `source_name`, `installed_by`, `updated_at`)
SELECT `id`, 'bb', 'bb', CASE WHEN `provenance` = 'builtin' OR `normalization_version` = 0 THEN 'source' ELSE 'user' END, `updated_at`
FROM `plugins` WHERE `source` LIKE 'builtin:%' AND `removed_at` IS NULL;--> statement-breakpoint
INSERT INTO `user_plugin_choices` (`plugin_id`, `removed_at`, `enabled`, `updated_at`)
SELECT `id`, NULL, `enabled`, `updated_at`
FROM `plugins` WHERE `source` LIKE 'builtin:%' AND (`provenance` = 'builtin' OR `normalization_version` = 0) AND `removed_at` IS NULL AND `enabled_follows_default` = 0;--> statement-breakpoint
INSERT INTO `user_plugin_choices` (`plugin_id`, `removed_at`, `enabled`, `updated_at`)
SELECT `id`, `removed_at`, NULL, `updated_at`
FROM `plugins` WHERE `removed_at` IS NOT NULL;--> statement-breakpoint
DELETE FROM `plugins` WHERE `removed_at` IS NOT NULL;--> statement-breakpoint
ALTER TABLE `plugins` DROP COLUMN `enabled_follows_default`;--> statement-breakpoint
ALTER TABLE `plugins` DROP COLUMN `removed_at`;