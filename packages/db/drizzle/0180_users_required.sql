PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_access_credentials` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`label` text NOT NULL,
	`token_hash` text,
	`dpop_jkt` text,
	`parent_id` text,
	`secure_only` integer NOT NULL,
	`origin` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_used_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`parent_id`) REFERENCES `access_credentials`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "access_credentials_kind_shape_check" CHECK(("__new_access_credentials"."kind" = 'device') = ("__new_access_credentials"."dpop_jkt" IS NOT NULL AND "__new_access_credentials"."token_hash" IS NULL) AND ("__new_access_credentials"."kind" = 'device-browser') = ("__new_access_credentials"."parent_id" IS NOT NULL))
);
--> statement-breakpoint
INSERT INTO `__new_access_credentials`("id", "user_id", "kind", "label", "token_hash", "dpop_jkt", "parent_id", "secure_only", "origin", "created_at", "last_used_at", "expires_at") SELECT "id", "user_id", "kind", "label", "token_hash", "dpop_jkt", "parent_id", "secure_only", "origin", "created_at", "last_used_at", "expires_at" FROM `access_credentials`;--> statement-breakpoint
DROP TABLE `access_credentials`;--> statement-breakpoint
ALTER TABLE `__new_access_credentials` RENAME TO `access_credentials`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `access_credentials_token_hash_unique` ON `access_credentials` (`token_hash`);--> statement-breakpoint
CREATE INDEX `access_credentials_parent_idx` ON `access_credentials` (`parent_id`);--> statement-breakpoint
CREATE TABLE `__new_threads` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`environment_id` text,
	`provider_id` text NOT NULL,
	`model_override` text,
	`reasoning_level_override` text,
	`title` text,
	`title_fallback` text,
	`section_id` text,
	`status` text DEFAULT 'starting' NOT NULL,
	`status_changed_at` integer DEFAULT 0 NOT NULL,
	`failure_kind` text,
	`startup_context` text,
	`parent_thread_id` text,
	`lifecycle_owner_thread_id` text,
	`source_thread_id` text,
	`origin_kind` text,
	`origin_plugin_id` text,
	`created_by_user_id` text NOT NULL,
	`visibility` text DEFAULT 'visible' NOT NULL,
	`parent_notifications` text DEFAULT 'auto' NOT NULL,
	`archived_at` integer,
	`pinned_at` integer,
	`pin_sort_key` text,
	`deleted_at` integer,
	`storage_deleted_at` integer,
	`last_read_at` integer,
	`latest_attention_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`environment_id`) REFERENCES `environments`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`section_id`) REFERENCES `thread_sections`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`parent_thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`lifecycle_owner_thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`source_thread_id`) REFERENCES `threads`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_threads`("id", "project_id", "environment_id", "provider_id", "model_override", "reasoning_level_override", "title", "title_fallback", "section_id", "status", "status_changed_at", "failure_kind", "startup_context", "parent_thread_id", "lifecycle_owner_thread_id", "source_thread_id", "origin_kind", "origin_plugin_id", "created_by_user_id", "visibility", "parent_notifications", "archived_at", "pinned_at", "pin_sort_key", "deleted_at", "storage_deleted_at", "last_read_at", "latest_attention_at", "created_at", "updated_at") SELECT "id", "project_id", "environment_id", "provider_id", "model_override", "reasoning_level_override", "title", "title_fallback", "section_id", "status", "status_changed_at", "failure_kind", "startup_context", "parent_thread_id", "lifecycle_owner_thread_id", "source_thread_id", "origin_kind", "origin_plugin_id", "created_by_user_id", "visibility", "parent_notifications", "archived_at", "pinned_at", "pin_sort_key", "deleted_at", "storage_deleted_at", "last_read_at", "latest_attention_at", "created_at", "updated_at" FROM `threads`;--> statement-breakpoint
DROP TABLE `threads`;--> statement-breakpoint
ALTER TABLE `__new_threads` RENAME TO `threads`;--> statement-breakpoint
CREATE INDEX `threads_project_id_idx` ON `threads` (`project_id`,`id`);--> statement-breakpoint
CREATE INDEX `threads_project_updated_idx` ON `threads` (`project_id`,`updated_at`);--> statement-breakpoint
CREATE INDEX `threads_project_archived_deleted_idx` ON `threads` (`project_id`,`archived_at`,`deleted_at`,`id`);--> statement-breakpoint
CREATE INDEX `threads_pin_sort_idx` ON `threads` (`archived_at`,`deleted_at`,`pin_sort_key`,`id`) WHERE "threads"."pinned_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `threads_environment_idx` ON `threads` (`environment_id`);--> statement-breakpoint
CREATE INDEX `threads_lifecycle_owner_idx` ON `threads` (`lifecycle_owner_thread_id`);--> statement-breakpoint
CREATE INDEX `threads_parent_idx` ON `threads` (`parent_thread_id`);--> statement-breakpoint
CREATE INDEX `threads_source_origin_idx` ON `threads` (`source_thread_id`,`origin_kind`);--> statement-breakpoint
CREATE INDEX `threads_origin_plugin_archived_idx` ON `threads` (`origin_plugin_id`,`archived_at`);--> statement-breakpoint
CREATE INDEX `threads_section_archived_deleted_idx` ON `threads` (`section_id`,`archived_at`,`deleted_at`,`id`);--> statement-breakpoint
CREATE INDEX `threads_archived_status_idx` ON `threads` (`archived_at`,`status`);--> statement-breakpoint
CREATE INDEX `threads_deleted_cleanup_idx` ON `threads` (`deleted_at`) WHERE "threads"."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `threads_environment_archived_deleted_idx` ON `threads` (`environment_id`,`archived_at`,`deleted_at`);--> statement-breakpoint
CREATE INDEX `threads_active_maintenance_idx` ON `threads` (`status`) WHERE "threads"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX `threads_fork_history_copy_idx` ON `threads` (`id`) WHERE (CASE WHEN json_valid("threads"."startup_context") THEN json_extract("threads"."startup_context", '$.historyCopy') END) IS NOT NULL;--> statement-breakpoint
CREATE INDEX `threads_search_order_idx` ON `threads` (("archived_at" IS NOT NULL),`updated_at`,`id`) WHERE "threads"."deleted_at" IS NULL AND "threads"."visibility" = 'visible';