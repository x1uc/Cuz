ALTER TABLE `board_items` ADD `priority` text DEFAULT 'medium' NOT NULL;
--> statement-breakpoint
UPDATE `board_items` SET `priority` = 'low', `status` = 'todo' WHERE `status` = 'low';
