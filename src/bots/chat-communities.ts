import { PrismaService } from '../prisma.service';

export type ChatCommunity = {
  id: number;
  name: string;
  iconUrl: string | null;
  shown: boolean;
};

export function chatCommunities(
  prisma: PrismaService,
  viewerId: number,
  userId: number,
) {
  return prisma.$queryRaw<ChatCommunity[]>`
    SELECT c."id", c."name", c."iconUrl", m."showChatActivity" AS shown
    FROM "Membership" m
    JOIN "Community" c ON c."id" = m."communityId"
    LEFT JOIN "CommunityBot" b ON b."communityId" = c."id"
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(x."messages"), 0) AS messages
      FROM "OAuthAccount" a
      JOIN "ChatActivity" x
        ON x."platform" = a."provider"
        AND x."accountId" = a."providerAccountId"
      WHERE a."userId" = m."userId" AND x."communityId" = c."id"
    ) t
    WHERE m."userId" = ${userId}
      AND CASE WHEN m."userId" = ${viewerId} THEN
        t.messages > 0
          OR b."discordGuildId" IS NOT NULL
          OR b."twitchUserId" IS NOT NULL
      ELSE
        m."showChatActivity" AND t.messages > 0 AND EXISTS (
          SELECT 1 FROM "Membership" v
          WHERE v."userId" = ${viewerId} AND v."communityId" = c."id"
        )
      END
    ORDER BY t.messages DESC, c."name", c."id"
  `;
}
