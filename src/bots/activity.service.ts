import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { AuthProvider } from '../../prisma/generated/client';
import { DAY, HOUR } from '../common/throttle';
import { canViewProfile } from '../posts/wall-access';
import { PrismaService } from '../prisma.service';
import { assertBotAccess } from './bot-access';

const FLUSH_MS = 10_000;
const TIME_ZONE = /^[A-Za-z][\w+/-]*$/;

export const ACTIVITY_RANGES = [7, 30, 90];

type Waiting = {
  communityId: number;
  platform: AuthProvider;
  accountId: string;
  hour: string;
  messages: number;
};

type ActivityRow = {
  day: string | null;
  discord: number;
  twitch: number;
  exp: number;
  members: number;
};

export function startOfHour(date: Date) {
  return new Date(Math.floor(date.getTime() / HOUR) * HOUR);
}

function dayIn(timeZone: string) {
  try {
    if (!TIME_ZONE.test(timeZone)) throw new Error();
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    throw new BadRequestException('Invalid time zone');
  }
}

function lastDays(today: string, count: number) {
  const end = new Date(`${today}T00:00:00Z`).getTime();
  return Array.from({ length: count }, (_, index) =>
    new Date(end - (count - 1 - index) * DAY).toISOString().slice(0, 10),
  );
}

@Injectable()
export class ActivityService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ActivityService.name);
  private waiting = new Map<string, Waiting>();
  private timer?: NodeJS.Timeout;

  constructor(private prisma: PrismaService) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.flush(), FLUSH_MS);
    this.timer.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.flush();
  }

  add(
    platform: AuthProvider,
    communityId: number,
    accountId: string,
    sentAt: Date,
  ) {
    this.wait({
      platform,
      communityId,
      accountId,
      hour: startOfHour(sentAt).toISOString(),
      messages: 1,
    });
  }

  async flush() {
    if (this.waiting.size === 0) return;
    const rows = [...this.waiting.values()];
    this.waiting = new Map();
    try {
      await this.prisma.$executeRaw`
        INSERT INTO "ChatActivity"
          ("communityId", "hour", "platform", "accountId", "messages")
        SELECT c."id", r."hour", r."platform"::"AuthProvider",
          r."accountId", r."messages"
        FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS r(
          "communityId" int, "hour" timestamp, "platform" text,
          "accountId" text, "messages" int
        )
        JOIN "Community" c ON c."id" = r."communityId"
        ON CONFLICT ("communityId", "hour", "platform", "accountId")
        DO UPDATE SET
          "messages" = "ChatActivity"."messages" + EXCLUDED."messages"
      `;
    } catch (error) {
      for (const row of rows) this.wait(row);
      this.logger.warn(
        `Couldn’t save chat activity: ${(error as Error).message}`,
      );
    }
  }

  async find(
    userId: number,
    communityId: number,
    count: number,
    timeZone: string,
  ) {
    await assertBotAccess(this.prisma, userId, communityId);
    const dates = lastDays(dayIn(timeZone), count);
    const rows = await this.prisma.$queryRaw<ActivityRow[]>`
      WITH activity AS (
        SELECT c."platform", c."messages", c."exp",
          to_char(
            c."hour" AT TIME ZONE 'UTC' AT TIME ZONE ${timeZone}::text,
            'YYYY-MM-DD'
          ) AS day,
          COALESCE(
            'user:' || m."userId", c."platform"::text || ':' || c."accountId"
          ) AS person
        FROM "ChatActivity" c
        LEFT JOIN "OAuthAccount" a
          ON a."provider" = c."platform"
          AND a."providerAccountId" = c."accountId"
        LEFT JOIN "Membership" m
          ON m."userId" = a."userId" AND m."communityId" = c."communityId"
        WHERE c."communityId" = ${communityId}
          AND c."hour" >= ${dates[0]}::text::timestamp
            AT TIME ZONE ${timeZone}::text AT TIME ZONE 'UTC'
      )
      SELECT day,
        COALESCE(sum("messages") FILTER (WHERE "platform" = 'discord'), 0)::float8
          AS discord,
        COALESCE(sum("messages") FILTER (WHERE "platform" = 'twitch'), 0)::float8
          AS twitch,
        COALESCE(sum("exp"), 0)::float8 AS exp,
        count(DISTINCT person)::int AS members
      FROM activity
      GROUP BY GROUPING SETS ((day), ())
    `;
    const byDay = new Map(rows.map((row) => [row.day, row]));
    const total = byDay.get(null);
    return {
      messages: (total?.discord ?? 0) + (total?.twitch ?? 0),
      members: total?.members ?? 0,
      exp: total?.exp ?? 0,
      days: dates.map((date) => {
        const row = byDay.get(date);
        return {
          date,
          discord: row?.discord ?? 0,
          twitch: row?.twitch ?? 0,
          members: row?.members ?? 0,
        };
      }),
    };
  }

  async year(
    viewerId: number,
    communityId: number,
    memberId: number,
    timeZone: string,
  ) {
    const today = dayIn(timeZone);
    const isSelf = memberId === viewerId;
    if (!isSelf) await this.assertShown(viewerId, communityId, memberId);

    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
    const dates = lastDays(today, 52 * 7 + weekday + 1);
    const [rows, bot, accounts] = await Promise.all([
      this.prisma.$queryRaw<{ day: string; discord: number; twitch: number }[]>`
        SELECT
          to_char(
            c."hour" AT TIME ZONE 'UTC' AT TIME ZONE ${timeZone}::text,
            'YYYY-MM-DD'
          ) AS day,
          COALESCE(sum(c."messages") FILTER (WHERE c."platform" = 'discord'), 0)::float8
            AS discord,
          COALESCE(sum(c."messages") FILTER (WHERE c."platform" = 'twitch'), 0)::float8
            AS twitch
        FROM "OAuthAccount" a
        JOIN "ChatActivity" c
          ON c."platform" = a."provider"
          AND c."accountId" = a."providerAccountId"
        WHERE a."userId" = ${memberId}
          AND c."communityId" = ${communityId}
          AND c."hour" >= ${dates[0]}::text::timestamp
            AT TIME ZONE ${timeZone}::text AT TIME ZONE 'UTC'
        GROUP BY day
      `,
      this.prisma.communityBot.findUnique({
        where: { communityId },
        select: { discordGuildId: true, twitchUserId: true },
      }),
      isSelf
        ? this.prisma.oAuthAccount.findMany({
            where: { userId: memberId },
            select: { provider: true },
          })
        : null,
    ]);
    const byDay = new Map(rows.map((row) => [row.day, row]));
    return {
      counting: [
        ...(bot?.discordGuildId ? ['discord'] : []),
        ...(bot?.twitchUserId ? ['twitch'] : []),
      ],
      connected: accounts?.map(({ provider }) => provider) ?? null,
      days: dates.map((date) => ({
        date,
        discord: byDay.get(date)?.discord ?? 0,
        twitch: byDay.get(date)?.twitch ?? 0,
      })),
    };
  }

  private async assertShown(
    viewerId: number,
    communityId: number,
    memberId: number,
  ) {
    const membership = await this.prisma.membership.findUnique({
      where: { userId_communityId: { userId: memberId, communityId } },
      select: {
        showChatActivity: true,
        user: { select: { id: true, isPublic: true } },
      },
    });
    if (
      !membership?.showChatActivity ||
      !(await canViewProfile(this.prisma, viewerId, membership.user))
    ) {
      throw new NotFoundException('This chat activity isn’t available');
    }
  }

  private wait(row: Waiting) {
    const key = [row.communityId, row.platform, row.accountId, row.hour].join();
    const saved = this.waiting.get(key);
    if (saved) saved.messages += row.messages;
    else this.waiting.set(key, { ...row });
  }
}
