import { Injectable, Logger } from '@nestjs/common';
import { AuthProvider } from '../../prisma/generated/client';
import { MINUTE } from '../common/throttle';
import { PrismaService } from '../prisma.service';
import { ActivityService, startOfHour } from './activity.service';

const RULES_TTL_MS = 30_000;
const RECENT_LIMIT = 10_000;

export type ChatMessage = {
  accountId: string;
  name: string;
  channelId: string;
  sentAt: Date;
};

type Rule = {
  id: number;
  channelId: string;
  amount: number;
  waitMinutes: number;
  enabled: boolean;
};

type Server = {
  communityId: number;
  expEnabled: boolean;
  rules: Rule[];
} | null;

@Injectable()
export class ExpService {
  private readonly logger = new Logger(ExpService.name);
  private readonly servers = new Map<
    string,
    { server: Server; expiresAt: number }
  >();
  private readonly recent = new Map<string, number>();

  constructor(
    private prisma: PrismaService,
    private activity: ActivityService,
  ) {}

  forget() {
    this.servers.clear();
    this.recent.clear();
  }

  async count(platform: AuthProvider, serverId: string, message: ChatMessage) {
    try {
      const server = await this.server(platform, serverId);
      if (!server) return;
      this.activity.add(
        platform,
        server.communityId,
        message.accountId,
        message.sentAt,
      );
      if (!server.expEnabled) return;
      const rule =
        server.rules.find(({ channelId }) => channelId === message.channelId) ??
        server.rules.find(({ channelId }) => channelId === '');
      if (!rule?.enabled) return;

      const key = `${rule.id}:${message.accountId}`;
      const sentAt = message.sentAt.getTime();
      if (sentAt < (this.recent.get(key) ?? 0)) return;

      await this.add(platform, server.communityId, rule, message);
      this.remember(key, sentAt + rule.waitMinutes * MINUTE);
    } catch (error) {
      this.logger.warn(`Couldn’t count EXP: ${(error as Error).message}`);
    }
  }

  private async add(
    platform: AuthProvider,
    communityId: number,
    rule: Rule,
    { accountId, name, sentAt }: ChatMessage,
  ) {
    const time = sentAt.toISOString();
    const hour = startOfHour(sentAt).toISOString();
    await this.prisma.$executeRaw`
      WITH claimed AS (
        INSERT INTO "ExpCooldown" ("ruleId", "accountId", "countedAt")
        VALUES (${rule.id}, ${accountId}, ${time}::text::timestamp)
        ON CONFLICT ("ruleId", "accountId") DO UPDATE
        SET "countedAt" = EXCLUDED."countedAt"
        WHERE "ExpCooldown"."countedAt"
          <= EXCLUDED."countedAt" - make_interval(mins => ${rule.waitMinutes}::int)
        RETURNING 1
      ),
      earned AS (
        INSERT INTO "ChatActivity"
          ("communityId", "hour", "platform", "accountId", "exp")
        SELECT ${communityId}::int, ${hour}::text::timestamp,
          ${platform}::text::"AuthProvider", ${accountId}::text,
          ${rule.amount}::int
        FROM claimed
        ON CONFLICT ("communityId", "hour", "platform", "accountId") DO UPDATE
        SET "exp" = "ChatActivity"."exp" + EXCLUDED."exp"
      )
      INSERT INTO "MemberExp"
        ("communityId", "platform", "accountId", "name", "exp")
      SELECT ${communityId}::int, ${platform}::text::"AuthProvider",
        ${accountId}::text, ${name}::text, ${rule.amount}::int
      FROM claimed
      ON CONFLICT ("communityId", "platform", "accountId") DO UPDATE
      SET "exp" = "MemberExp"."exp" + EXCLUDED."exp", "name" = EXCLUDED."name"
    `;
  }

  private remember(key: string, until: number) {
    if (this.recent.size >= RECENT_LIMIT) {
      const now = Date.now();
      for (const [saved, expiresAt] of this.recent) {
        if (expiresAt <= now) this.recent.delete(saved);
      }
      if (this.recent.size >= RECENT_LIMIT) this.recent.clear();
    }
    this.recent.set(key, until);
  }

  private async server(platform: AuthProvider, id: string): Promise<Server> {
    const key = `${platform}:${id}`;
    const saved = this.servers.get(key);
    if (saved && saved.expiresAt > Date.now()) return saved.server;

    const bot = await this.prisma.communityBot.findUnique({
      where:
        platform === 'discord' ? { discordGuildId: id } : { twitchUserId: id },
      select: {
        communityId: true,
        expEnabled: true,
        community: {
          select: {
            expRules: {
              where: { platform },
              select: {
                id: true,
                channelId: true,
                amount: true,
                waitMinutes: true,
                enabled: true,
              },
            },
          },
        },
      },
    });
    const server = bot && {
      communityId: bot.communityId,
      expEnabled: bot.expEnabled,
      rules: bot.community.expRules,
    };
    this.servers.set(key, { server, expiresAt: Date.now() + RULES_TTL_MS });
    return server;
  }
}
