ALTER TABLE "HashtagUsage"
  DROP CONSTRAINT "HashtagUsage_one_source_check",
  ADD CONSTRAINT "HashtagUsage_one_source_check" CHECK (
    (("postId" IS NOT NULL)::int + ("commentId" IS NOT NULL)::int + ("forumPostId" IS NOT NULL)::int) = 1
    AND ("targetPostId" IS NULL OR "targetActivityId" IS NULL)
    AND ("commentId" IS NOT NULL OR ("targetPostId" IS NULL AND "targetActivityId" IS NULL))
  );
