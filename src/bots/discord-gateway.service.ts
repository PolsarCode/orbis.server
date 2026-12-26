import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { WebSocketManager, WebSocketShardEvents } from '@discordjs/ws';
import { MINUTE } from '../common/throttle';
import { BotService } from './bot.service';
import { CommandService } from './command.service';
import { typedCommand } from './commands';
import {
  discordBotReadsText,
  discordBotToken,
  discordRest,
  registerDiscordCommands,
  replyInDiscord,
} from './discord-rest';
import { ExpService } from './exp.service';

const GUILDS = 1 << 0;
const GUILD_MESSAGES = 1 << 9;
const MESSAGE_CONTENT = 1 << 15;
const DEFAULT = 0;
const REPLY = 19;

type Thread = { id: string; parent_id?: string | null };

export type DiscordEvent = { t: string; d: any };

@Injectable()
export class DiscordGatewayService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DiscordGatewayService.name);
  private readonly threads = new Map<
    string,
    { parentId: string; guildId: string }
  >();
  private manager?: WebSocketManager;
  private retry?: NodeJS.Timeout;

  constructor(
    private bots: BotService,
    private exp: ExpService,
    private commands: CommandService,
  ) {}

  onModuleInit() {
    if (discordBotToken()) void this.connect();
  }

  async onModuleDestroy() {
    clearTimeout(this.retry);
    await this.manager?.destroy();
  }

  async receive({ t, d }: DiscordEvent) {
    try {
      switch (t) {
        case 'READY':
          await this.registerCommands(d.application.id);
          return await this.checkServers(d);
        case 'GUILD_CREATE':
          return this.saveThreads(d.id, d.threads);
        case 'THREAD_LIST_SYNC':
          return this.saveThreads(d.guild_id, d.threads);
        case 'THREAD_CREATE':
        case 'THREAD_UPDATE':
          return this.saveThreads(d.guild_id, [d]);
        case 'THREAD_DELETE':
          this.threads.delete(d.id);
          return;
        case 'GUILD_DELETE':
          return await this.leftServer(d);
        case 'MESSAGE_CREATE':
          return await this.readMessage(d);
      }
    } catch (error) {
      this.logger.warn(
        `Couldn’t handle ${t} from Discord: ${(error as Error).message}`,
      );
    }
  }

  private async intents() {
    const readsText = await discordBotReadsText().catch((error: Error) => {
      this.warn(error);
      return false;
    });
    return GUILDS | GUILD_MESSAGES | (readsText ? MESSAGE_CONTENT : 0);
  }

  private async connect() {
    const manager = new WebSocketManager({
      token: discordBotToken()!,
      intents: await this.intents(),
      rest: discordRest(),
    });
    this.manager = manager;
    manager.on(WebSocketShardEvents.Dispatch, (event) => {
      void this.receive(event as DiscordEvent);
    });
    manager.on(WebSocketShardEvents.Error, (error) => this.warn(error));
    manager.on(WebSocketShardEvents.SocketError, (error) => this.warn(error));
    try {
      await manager.connect();
    } catch (error) {
      this.warn(error as Error);
      this.retry = setTimeout(() => void this.connect(), MINUTE);
      this.retry.unref();
    }
  }

  private async registerCommands(applicationId: string) {
    try {
      await registerDiscordCommands(applicationId);
    } catch (error) {
      this.logger.warn(
        `Couldn’t register Discord commands: ${(error as Error).message}`,
      );
    }
  }

  private async checkServers({
    guilds,
    shard = [0, 1],
  }: {
    guilds: { id: string }[];
    shard?: [number, number];
  }) {
    const present = new Set(guilds.map(({ id }) => id));
    const [shardId, shardCount] = shard;
    const missing = (await this.bots.connectedGuilds()).filter(
      (id) =>
        Number((BigInt(id) >> BigInt(22)) % BigInt(shardCount)) === shardId &&
        !present.has(id),
    );
    await this.bots.removedFromDiscord(missing);
  }

  private async leftServer({
    id,
    unavailable,
  }: {
    id: string;
    unavailable?: boolean;
  }) {
    if (unavailable) return;
    for (const [threadId, { guildId }] of this.threads) {
      if (guildId === id) this.threads.delete(threadId);
    }
    await this.bots.removedFromDiscord([id]);
  }

  private saveThreads(guildId: string, threads: Thread[] = []) {
    for (const { id, parent_id: parentId } of threads) {
      if (parentId) this.threads.set(id, { parentId, guildId });
    }
  }

  private async readMessage(message: DiscordEvent['d']) {
    const {
      author,
      member,
      guild_id: guildId,
      channel_id: channelId,
    } = message;
    if (
      !guildId ||
      author.bot ||
      message.webhook_id ||
      (message.type !== DEFAULT && message.type !== REPLY)
    ) {
      return;
    }
    const name = typedCommand(message.content);
    if (name) {
      if (await this.bots.commandIsOn('discord', guildId, name)) {
        await replyInDiscord(
          channelId,
          message.id,
          await this.commands.run(name, {
            platform: 'discord',
            serverId: guildId,
            accountId: author.id,
          }),
        );
      }
      return;
    }
    await this.exp.count('discord', guildId, {
      accountId: author.id,
      name: member?.nick ?? author.global_name ?? author.username,
      channelId: this.threads.get(channelId)?.parentId ?? channelId,
      sentAt: new Date(message.timestamp),
    });
  }

  private warn(error: Error) {
    this.logger.warn(`Discord connection: ${error.message}`);
  }
}
