CREATE TABLE `thread_timeline_rows` (
	`thread_id` text NOT NULL,
	`parent_path` text NOT NULL,
	`position` integer NOT NULL,
	`source_seq_start` integer NOT NULL,
	`source_seq_end` integer NOT NULL,
	`starts_segment` integer NOT NULL,
	`child_count` integer NOT NULL,
	`shows_children` integer NOT NULL,
	`message_seq` integer,
	`delegation_item_id` text,
	`output_sequence` integer,
	`output_retention_json` text,
	`data` text NOT NULL,
	PRIMARY KEY(`thread_id`, `parent_path`, `position`),
	FOREIGN KEY (`thread_id`) REFERENCES `thread_timelines`(`thread_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `thread_timeline_rows_root_sequence_idx` ON `thread_timeline_rows` (`thread_id`,`source_seq_start`,`source_seq_end`,`starts_segment`) WHERE "thread_timeline_rows"."parent_path" = '';--> statement-breakpoint
CREATE INDEX `thread_timeline_rows_message_idx` ON `thread_timeline_rows` (`thread_id`,`message_seq`,`parent_path`,`position`) WHERE "thread_timeline_rows"."message_seq" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `thread_timeline_rows_delegation_idx` ON `thread_timeline_rows` (`thread_id`,`delegation_item_id`) WHERE "thread_timeline_rows"."delegation_item_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `thread_timelines` (
	`thread_id` text PRIMARY KEY NOT NULL,
	`projection_key` text NOT NULL,
	`max_sequence` integer,
	`live_status_json` text,
	FOREIGN KEY (`thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `thread_timelines_unfinished_idx` ON `thread_timelines` (`thread_id`) WHERE "thread_timelines"."max_sequence" IS NULL;