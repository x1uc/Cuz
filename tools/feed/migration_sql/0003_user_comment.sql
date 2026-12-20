ALTER TABLE `feed_posts` ADD `user_comment` text;--> statement-breakpoint
UPDATE feed_posts
SET user_comment = NULLIF(trim(json_extract(metadata, '$.user_comment')), ''),
    metadata = json_remove(metadata, '$.user_comment')
WHERE source = 'twitter' AND json_type(metadata, '$.user_comment') = 'text';
