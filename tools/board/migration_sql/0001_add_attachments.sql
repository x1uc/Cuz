CREATE TABLE `board_attachment_blobs` (
	`attachment_id` text PRIMARY KEY NOT NULL,
	`data` blob NOT NULL,
	`sha256` text,
	FOREIGN KEY (`attachment_id`) REFERENCES `board_attachments`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `board_attachments` (
	`id` text PRIMARY KEY NOT NULL,
	`item_id` text NOT NULL,
	`original_name` text NOT NULL,
	`mime_type` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `board_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_board_attachments_item` ON `board_attachments` (`item_id`,`sort_order`,`created_at`);