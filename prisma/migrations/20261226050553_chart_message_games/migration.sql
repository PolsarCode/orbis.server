UPDATE "DiscordChartChannel"
SET "message" = regexp_replace("message", '\{type\}', 'Games', 'gi')
WHERE "message" ~* '\{type\}';
