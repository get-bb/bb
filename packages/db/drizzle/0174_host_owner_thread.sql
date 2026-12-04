ALTER TABLE `hosts` ADD `owner_thread_id` text;--> statement-breakpoint
CREATE INDEX `hosts_owner_thread_idx` ON `hosts` (`owner_thread_id`) WHERE "hosts"."owner_thread_id" IS NOT NULL;