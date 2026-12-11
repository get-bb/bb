ALTER TABLE `queued_thread_messages` ADD `presentation` text DEFAULT 'message' NOT NULL;--> statement-breakpoint
ALTER TABLE `threads` ADD `incoming_message_display` text DEFAULT 'full' NOT NULL;