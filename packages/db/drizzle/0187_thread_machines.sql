ALTER TABLE `access_grants` ADD `host_ids` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `access_invites` ADD `host_ids` text DEFAULT '[]' NOT NULL;