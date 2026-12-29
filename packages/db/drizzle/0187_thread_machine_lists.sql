CREATE TABLE `thread_machine_lists` (
	`thread_id` text PRIMARY KEY NOT NULL,
	`host_ids` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade
);
