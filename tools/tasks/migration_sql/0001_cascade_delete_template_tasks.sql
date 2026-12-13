PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_tasks_items` (
	`id` text PRIMARY KEY NOT NULL,
	`task_date` text NOT NULL,
	`template_id` text,
	`title` text NOT NULL,
	`notes` text,
	`remind_time` text NOT NULL,
	`remind_at` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`reminded_at` integer,
	`completed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`template_id`) REFERENCES `tasks_templates`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_tasks_items`("id", "task_date", "template_id", "title", "notes", "remind_time", "remind_at", "status", "reminded_at", "completed_at", "created_at", "updated_at") SELECT "id", "task_date", "template_id", "title", "notes", "remind_time", "remind_at", "status", "reminded_at", "completed_at", "created_at", "updated_at" FROM `tasks_items`;--> statement-breakpoint
DROP TABLE `tasks_items`;--> statement-breakpoint
ALTER TABLE `__new_tasks_items` RENAME TO `tasks_items`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_tasks_items_template_date` ON `tasks_items` (`template_id`,`task_date`);--> statement-breakpoint
CREATE INDEX `idx_tasks_items_date` ON `tasks_items` (`task_date`,`remind_time`);--> statement-breakpoint
CREATE INDEX `idx_tasks_items_due` ON `tasks_items` (`status`,`reminded_at`,`remind_at`);