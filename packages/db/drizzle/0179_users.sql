CREATE TABLE IF NOT EXISTS `users` (
	`id` text PRIMARY KEY NOT NULL,
	`display_name` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `users` (`id`, `display_name`) SELECT 'usr_' || lower(hex(randomblob(16))), 'Owner' WHERE NOT EXISTS (SELECT 1 FROM `users`);--> statement-breakpoint
ALTER TABLE `access_credentials` ADD `user_id` text REFERENCES users(id);--> statement-breakpoint
UPDATE `access_credentials` SET `user_id` = (SELECT `id` FROM `users` ORDER BY rowid LIMIT 1);--> statement-breakpoint
ALTER TABLE `queued_thread_messages` ADD `sender_user_id` text REFERENCES users(id);--> statement-breakpoint
UPDATE `queued_thread_messages` SET `sender_user_id` = (SELECT `id` FROM `users` ORDER BY rowid LIMIT 1) WHERE `system_notice` IS NULL;--> statement-breakpoint
ALTER TABLE `threads` ADD `created_by_user_id` text REFERENCES users(id);--> statement-breakpoint
UPDATE `threads` SET `created_by_user_id` = (SELECT `id` FROM `users` ORDER BY rowid LIMIT 1);
