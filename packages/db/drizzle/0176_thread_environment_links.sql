CREATE TABLE `thread_environment_links` (
	`thread_id` text NOT NULL,
	`environment_id` text NOT NULL,
	`origin` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`thread_id`, `environment_id`),
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`environment_id`) REFERENCES `environments`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `thread_environment_links_environment_idx` ON `thread_environment_links` (`environment_id`);--> statement-breakpoint
INSERT INTO `thread_environment_links` (`thread_id`, `environment_id`, `origin`, `created_at`)
SELECT substr(`held_by`, 8), `id`, 'made', `created_at`
FROM `environments`
WHERE `held_by` LIKE 'thread:%' AND `status` <> 'destroyed'
AND EXISTS (SELECT 1 FROM `threads` WHERE `threads`.`id` = substr(`environments`.`held_by`, 8));