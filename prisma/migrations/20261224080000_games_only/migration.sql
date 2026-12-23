BEGIN;

CREATE TEMP TABLE "removed_post" ON COMMIT DROP AS
  SELECT "id" FROM "Post" WHERE "mediaType" IN ('anime', 'manga');
CREATE TEMP TABLE "removed_activity" ON COMMIT DROP AS
  SELECT activity."id" FROM "LibraryActivity" AS activity
  JOIN "LibraryEntry" AS entry ON entry."id" = activity."entryId"
  WHERE entry."mediaType" IN ('anime', 'manga');
CREATE TEMP TABLE "removed_chart" ON COMMIT DROP AS
  SELECT "id" FROM "ChartDiscussion" WHERE "mediaType" IN ('anime', 'manga');
CREATE TEMP TABLE "removed_comment" ON COMMIT DROP AS
  SELECT "id" FROM "Comment"
  WHERE ("commentableType" = 'post' AND "commentableId" IN (SELECT "id" FROM "removed_post"))
     OR ("commentableType" = 'activity' AND "commentableId" IN (SELECT "id" FROM "removed_activity"))
     OR ("commentableType" = 'chart' AND "commentableId" IN (SELECT "id" FROM "removed_chart"));

DELETE FROM "Like"
WHERE ("likeableType" = 'post' AND "likeableId" IN (SELECT "id" FROM "removed_post"))
   OR ("likeableType" = 'activity' AND "likeableId" IN (SELECT "id" FROM "removed_activity"))
   OR ("likeableType" = 'comment' AND "likeableId" IN (SELECT "id" FROM "removed_comment"));
DELETE FROM "Bookmark"
WHERE "bookmarkableType" = 'post' AND "bookmarkableId" IN (SELECT "id" FROM "removed_post");
DELETE FROM "ContentReport"
WHERE ("targetType" = 'post' AND "targetId" IN (SELECT "id" FROM "removed_post"))
   OR ("targetType" = 'comment' AND "targetId" IN (SELECT "id" FROM "removed_comment"));
DELETE FROM "DiscordMessage"
WHERE ("targetType" = 'post' AND "targetId" IN (SELECT "id" FROM "removed_post"))
   OR ("targetType" = 'activity' AND "targetId" IN (SELECT "id" FROM "removed_activity"));

DELETE FROM "Notification"
WHERE "type" = 'episode_aired'
   OR "link" LIKE '/library/anime/%'
   OR "link" LIKE '/library/manga/%'
   OR ("link" LIKE '/library?tab=charts%' AND "link" NOT LIKE '%type=game%')
   OR substring("link" FROM '[?&]activity=([0-9]+)') IN (SELECT "id"::text FROM "removed_activity");

DELETE FROM "Comment" WHERE "id" IN (SELECT "id" FROM "removed_comment");
DELETE FROM "Post" WHERE "id" IN (SELECT "id" FROM "removed_post");
DELETE FROM "ChartDiscussion" WHERE "id" IN (SELECT "id" FROM "removed_chart");
DELETE FROM "LibraryEntry" WHERE "mediaType" IN ('anime', 'manga');

DELETE FROM "FacebookChartPost" WHERE "mediaType" IN ('anime', 'manga');
DELETE FROM "DiscordChartPost" WHERE "mediaType" IN ('anime', 'manga');
UPDATE "FacebookPost" SET "subject" = NULL, "label" = 'Earlier post'
WHERE "subject" LIKE 'anime:%'
   OR "subject" LIKE 'manga:%'
   OR "period" LIKE '%:anime'
   OR "period" LIKE '%:manga'
   OR ("kind" IN ('debate', 'most-added') AND "label" ~* '\m(anime|manga)\M');
DELETE FROM "Setting" WHERE "key" IN ('anime-spotlight', 'igdb-charts-imported');

UPDATE "User" SET "mutedNotifications" = array_remove("mutedNotifications", 'episode_aired')
WHERE 'episode_aired' = ANY("mutedNotifications");

-- AlterEnum
CREATE TYPE "MediaType_new" AS ENUM ('game');
ALTER TABLE "LibraryEntry" ALTER COLUMN "mediaType" TYPE "MediaType_new" USING ("mediaType"::text::"MediaType_new");
ALTER TABLE "Post" ALTER COLUMN "mediaType" TYPE "MediaType_new" USING ("mediaType"::text::"MediaType_new");
ALTER TABLE "ChartDiscussion" ALTER COLUMN "mediaType" TYPE "MediaType_new" USING ("mediaType"::text::"MediaType_new");
ALTER TABLE "FacebookChartPost" ALTER COLUMN "mediaType" TYPE "MediaType_new" USING ("mediaType"::text::"MediaType_new");
ALTER TABLE "DiscordChartPost" ALTER COLUMN "mediaType" TYPE "MediaType_new" USING ("mediaType"::text::"MediaType_new");
ALTER TYPE "MediaType" RENAME TO "MediaType_old";
ALTER TYPE "MediaType_new" RENAME TO "MediaType";
DROP TYPE "public"."MediaType_old";

-- AlterEnum
CREATE TYPE "NotificationType_new" AS ENUM ('post_comment', 'comment_reply', 'friend_request', 'friend_accepted', 'report_status', 'report_assigned', 'report_comment', 'wall_post', 'mention', 'forum_reply', 'forum_quote', 'repost', 'quote', 'game_released', 'game_date');
ALTER TABLE "User" ALTER COLUMN "mutedNotifications" DROP DEFAULT;
ALTER TABLE "User" ALTER COLUMN "mutedNotifications" TYPE "NotificationType_new"[] USING ("mutedNotifications"::text::"NotificationType_new"[]);
ALTER TABLE "Notification" ALTER COLUMN "type" TYPE "NotificationType_new" USING ("type"::text::"NotificationType_new");
ALTER TABLE "LibraryNotice" ALTER COLUMN "kind" TYPE "NotificationType_new" USING ("kind"::text::"NotificationType_new");
ALTER TYPE "NotificationType" RENAME TO "NotificationType_old";
ALTER TYPE "NotificationType_new" RENAME TO "NotificationType";
DROP TYPE "public"."NotificationType_old";
ALTER TABLE "User" ALTER COLUMN "mutedNotifications" SET DEFAULT ARRAY[]::"NotificationType"[];

-- AlterTable
ALTER TABLE "DiscordChartChannel" DROP COLUMN "sendAnime",
DROP COLUMN "sendManga";

-- AlterTable
ALTER TABLE "LibraryActivity" DROP COLUMN "progressFrom",
DROP COLUMN "progressTo";

-- AlterTable
ALTER TABLE "LibraryEntry" DROP COLUMN "progress",
DROP COLUMN "total";

COMMIT;
