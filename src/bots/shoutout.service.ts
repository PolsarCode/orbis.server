import { Injectable, Logger } from '@nestjs/common';
import { ShoutoutAudience } from '../../prisma/generated/client';
import { HOUR, MINUTE } from '../common/throttle';
import { PrismaService } from '../prisma.service';
import { MAX_COOLDOWN_HOURS, SaveShoutoutDto } from './dto/save-shoutout.dto';
import { lastTwitchGame, twitchIsLive, twitchUserType } from './twitch-api';
import { TwitchChatService } from './twitch-chat.service';

export const SHOUTOUT = {
  name: 'shoutout',
  description:
    'Automatically shout out other streamers when they chat while you’re live',
};

export type ShoutoutSettings = {
  enabled: boolean;
  message: string;
  audience: ShoutoutAudience;
  cooldownHours: number;
  skip: string[];
};

const DEFAULTS: ShoutoutSettings = {
  enabled: false,
  message: '🎉 Big shoutout to {name}! Catch their stream at {link}',
  audience: ShoutoutAudience.affiliate,
  cooldownHours: 12,
  skip: [],
};

const SETTINGS_TTL_MS = 30_000;
const LIVE_TTL_MS = MINUTE;
const RECENT_LIMIT = 10_000;
const CHAT_MESSAGE_MAX = 500;
const CHANNEL_GAP_MS = 5_000;
const WINDOW_MS = 30_000;
const WINDOW_LIMIT = 10;
const UNKNOWN_GAME = 'something new';

const qualifyingTypes: Record<
  Exclude<ShoutoutAudience, 'everyone'>,
  string[]
> = {
  affiliate: ['affiliate', 'partner'],
  partner: ['partner'],
};

export type Chatter = {
  channelId: string;
  channelName: string;
  botId: string;
  id: string;
  login: string;
  name: string;
};

type Channel = (ShoutoutSettings & { communityId: number }) | null;

@Injectable()
export class ShoutoutService {
  private readonly logger = new Logger(ShoutoutService.name);
  private readonly channels = new Map<
    string,
    { channel: Channel; expiresAt: number }
  >();
  private readonly live = new Map<
    string,
    { isLive: boolean; expiresAt: number }
  >();
  private readonly recent = new Map<string, number>();
  private readonly lastSent = new Map<string, number>();
  private sends: number[] = [];

  constructor(
    private prisma: PrismaService,
    private chat: TwitchChatService,
  ) {}

  async settings(communityId: number): Promise<ShoutoutSettings> {
    const saved = await this.prisma.shoutout.findUnique({
      where: { communityId },
      omit: { communityId: true },
    });
    return saved ?? DEFAULTS;
  }

  async save(
    communityId: number,
    settings: SaveShoutoutDto | { enabled: boolean },
  ) {
    await this.prisma.shoutout.upsert({
      where: { communityId },
      create: { ...DEFAULTS, ...settings, communityId },
      update: { ...settings },
    });
    this.channels.clear();
    this.recent.clear();
  }

  async greet(chatter: Chatter) {
    try {
      const channel = await this.channel(chatter.channelId);
      if (!channel?.enabled || channel.skip.includes(chatter.login)) return;

      const key = `${chatter.channelId}:${chatter.id}`;
      const now = Date.now();
      if (now < (this.recent.get(key) ?? 0)) return;
      if (!(await this.isLive(chatter.channelId))) return;

      const cooldown = channel.cooldownHours * HOUR;
      const person = {
        communityId: channel.communityId,
        accountId: chatter.id,
      };
      const sent = await this.prisma.shoutoutSent.findUnique({
        where: { communityId_accountId: person },
      });
      if (sent && sent.sentAt.getTime() + cooldown > now) {
        this.remember(key, sent.sentAt.getTime() + cooldown);
        return;
      }
      if (!(await this.qualifies(channel.audience, chatter.id))) {
        this.remember(key, now + HOUR);
        return;
      }

      const message = await this.fill(channel.message, chatter);
      if (!this.reserve(chatter.channelId)) return;
      if (!(await this.claim(person, channel.cooldownHours))) return;
      this.remember(key, now + cooldown);

      const delivered = await this.chat.send({
        broadcaster_id: chatter.channelId,
        sender_id: chatter.botId,
        message,
      });
      if (!delivered) {
        await this.prisma.shoutoutSent.deleteMany({ where: person });
        this.remember(key, now + MINUTE);
      }
    } catch (error) {
      this.logger.warn(`Couldn’t give a shoutout: ${(error as Error).message}`);
    }
  }

  private async claim(
    { communityId, accountId }: { communityId: number; accountId: string },
    cooldownHours: number,
  ) {
    const now = new Date();
    await this.prisma.shoutoutSent.deleteMany({
      where: {
        sentAt: { lt: new Date(now.getTime() - MAX_COOLDOWN_HOURS * HOUR) },
      },
    });
    const claimed = await this.prisma.$executeRaw`
      INSERT INTO "ShoutoutSent" ("communityId", "accountId", "sentAt")
      VALUES (${communityId}, ${accountId}, ${now.toISOString()}::text::timestamp)
      ON CONFLICT ("communityId", "accountId") DO UPDATE
      SET "sentAt" = EXCLUDED."sentAt"
      WHERE "ShoutoutSent"."sentAt"
        <= EXCLUDED."sentAt" - make_interval(hours => ${cooldownHours}::int)
    `;
    return claimed === 1;
  }

  private async qualifies(audience: ShoutoutAudience, accountId: string) {
    if (audience === 'everyone') return true;
    const type = await twitchUserType(accountId);
    return qualifyingTypes[audience].includes(type);
  }

  private async fill(
    message: string,
    { id, login, name, channelName }: Chatter,
  ) {
    const values: Record<string, string> = {
      name,
      link: `https://twitch.tv/${login}`,
      channel: channelName,
    };
    if (/\{game\}/i.test(message)) {
      values.game =
        (await lastTwitchGame(id).catch(() => null)) || UNKNOWN_GAME;
    }
    return message
      .replace(
        /\{(\w+)\}/g,
        (match, variable: string) => values[variable.toLowerCase()] ?? match,
      )
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, CHAT_MESSAGE_MAX);
  }

  private reserve(channelId: string) {
    const now = Date.now();
    this.sends = this.sends.filter((sentAt) => sentAt > now - WINDOW_MS);
    if (
      this.sends.length >= WINDOW_LIMIT ||
      now - (this.lastSent.get(channelId) ?? 0) < CHANNEL_GAP_MS
    ) {
      return false;
    }
    this.sends.push(now);
    this.lastSent.set(channelId, now);
    return true;
  }

  private async isLive(channelId: string) {
    const known = this.live.get(channelId);
    if (known && known.expiresAt > Date.now()) return known.isLive;
    const isLive = await twitchIsLive(channelId);
    this.live.set(channelId, { isLive, expiresAt: Date.now() + LIVE_TTL_MS });
    return isLive;
  }

  private async channel(twitchUserId: string): Promise<Channel> {
    const known = this.channels.get(twitchUserId);
    if (known && known.expiresAt > Date.now()) return known.channel;
    const channel = await this.prisma.shoutout.findFirst({
      where: { community: { bot: { twitchUserId } } },
    });
    this.channels.set(twitchUserId, {
      channel,
      expiresAt: Date.now() + SETTINGS_TTL_MS,
    });
    return channel;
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
}
