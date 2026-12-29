CREATE TABLE `access_grants` (
	`user_id` text NOT NULL,
	`level` text NOT NULL,
	`target_id` text NOT NULL,
	`role` text NOT NULL,
	`invite_id` text,
	`granted_by_user_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `level`, `target_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`invite_id`) REFERENCES `access_invites`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`granted_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `access_grants_target_idx` ON `access_grants` (`level`,`target_id`);--> statement-breakpoint
CREATE INDEX `access_grants_invite_idx` ON `access_grants` (`invite_id`);--> statement-breakpoint
CREATE TABLE `access_invites` (
	`id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`level` text NOT NULL,
	`target_id` text NOT NULL,
	`role` text NOT NULL,
	`note` text NOT NULL,
	`max_uses` integer NOT NULL,
	`uses` integer DEFAULT 0 NOT NULL,
	`created_by_user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`revoked_at` integer,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `access_invites_token_hash_unique` ON `access_invites` (`token_hash`);--> statement-breakpoint
CREATE TABLE `access_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` integer NOT NULL,
	`actor_user_id` text,
	`action` text NOT NULL,
	`subject_user_id` text,
	`level` text,
	`target_id` text,
	`role` text,
	`detail` text
);
--> statement-breakpoint
CREATE INDEX `access_log_at_idx` ON `access_log` (`at`);--> statement-breakpoint
CREATE TABLE `member_thread_sections` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `member_thread_sections_name_idx` ON `member_thread_sections` (`user_id`,`name`);--> statement-breakpoint
CREATE TABLE `member_thread_state` (
	`user_id` text NOT NULL,
	`thread_id` text NOT NULL,
	`last_read_at` integer,
	`pinned_at` integer,
	`pin_sort_key` text,
	`section_id` text,
	PRIMARY KEY(`user_id`, `thread_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`section_id`) REFERENCES `member_thread_sections`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `member_thread_state_thread_idx` ON `member_thread_state` (`thread_id`);--> statement-breakpoint
CREATE INDEX `member_thread_state_section_idx` ON `member_thread_state` (`section_id`);--> statement-breakpoint
CREATE TABLE `member_thread_tabs` (
	`user_id` text NOT NULL,
	`thread_id` text NOT NULL,
	`tabs_json` text NOT NULL,
	`revision` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `thread_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `member_thread_tabs_thread_idx` ON `member_thread_tabs` (`thread_id`);--> statement-breakpoint
CREATE TABLE `member_ui_preferences` (
	`user_id` text NOT NULL,
	`key` text NOT NULL,
	`value_json` text NOT NULL,
	`revision` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `key`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `plugin_audiences` (
	`plugin_id` text PRIMARY KEY NOT NULL,
	`audience` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `user_identities` (
	`provider` text NOT NULL,
	`subject` text NOT NULL,
	`user_id` text NOT NULL,
	`label` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`provider`, `subject`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `user_identities_user_idx` ON `user_identities` (`user_id`);--> statement-breakpoint
ALTER TABLE `hosts` ADD `owner_user_id` text REFERENCES users(id);--> statement-breakpoint
ALTER TABLE `hosts` ADD `is_shared` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `pending_interactions` ADD `resolved_by_user_id` text REFERENCES users(id);--> statement-breakpoint
ALTER TABLE `projects` ADD `is_private` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `threads` ADD `is_private` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `is_owner` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `created_at` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `removed_at` integer;--> statement-breakpoint
CREATE UNIQUE INDEX `users_owner_idx` ON `users` (`is_owner`) WHERE "users"."is_owner" = 1;--> statement-breakpoint
UPDATE `users` SET `is_owner` = 1 WHERE rowid = (SELECT rowid FROM `users` ORDER BY rowid LIMIT 1);
