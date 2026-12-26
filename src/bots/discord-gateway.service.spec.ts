import { BotService } from './bot.service';
import { CommandService } from './command.service';
import { DiscordGatewayService } from './discord-gateway.service';
import { registerDiscordCommands, replyInDiscord } from './discord-rest';
import { ExpService } from './exp.service';

jest.mock('./discord-rest');

const GUILD = '300000000000000001';
const ready = {
  t: 'READY',
  d: { application: { id: 'app' }, guilds: [{ id: GUILD }] },
};

describe('DiscordGatewayService', () => {
  const bots = {
    connectedGuilds: jest.fn(),
    removedFromDiscord: jest.fn(),
    commandIsOn: jest.fn(),
  };
  const exp = { count: jest.fn() };
  const commands = { run: jest.fn() };
  let service: DiscordGatewayService;

  const message = (overrides: object = {}) => ({
    t: 'MESSAGE_CREATE',
    d: {
      id: '700',
      type: 0,
      guild_id: GUILD,
      channel_id: 'general',
      timestamp: '2026-12-25T10:00:00.000Z',
      content: '',
      author: { id: '30', username: 'milo', global_name: 'Milo' },
      member: { nick: null },
      ...overrides,
    },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    service = new DiscordGatewayService(
      bots as unknown as BotService,
      exp as unknown as ExpService,
      commands as unknown as CommandService,
    );
  });

  it('counts messages and replies', async () => {
    await service.receive(message());
    await service.receive(message({ type: 19, member: { nick: 'Mi' } }));

    expect(exp.count).toHaveBeenNthCalledWith(1, 'discord', GUILD, {
      accountId: '30',
      name: 'Milo',
      channelId: 'general',
      sentAt: new Date('2026-12-25T10:00:00.000Z'),
    });
    expect(exp.count.mock.calls[1][2].name).toBe('Mi');
  });

  it.each(['!ping', ' !PING please'])(
    'answers %p without counting it',
    async (content) => {
      bots.commandIsOn.mockResolvedValue(true);
      commands.run.mockResolvedValue({ content: '🏓 Pong!' });
      await service.receive(message({ content }));
      expect(bots.commandIsOn).toHaveBeenCalledWith('discord', GUILD, 'ping');
      expect(replyInDiscord).toHaveBeenCalledWith('general', '700', {
        content: '🏓 Pong!',
      });
      expect(commands.run).toHaveBeenCalledWith('ping', {
        platform: 'discord',
        serverId: GUILD,
        accountId: '30',
      });
      expect(exp.count).not.toHaveBeenCalled();
    },
  );

  it('stays quiet when the command is off', async () => {
    bots.commandIsOn.mockResolvedValue(false);
    await service.receive(message({ content: '!ping' }));
    expect(replyInDiscord).not.toHaveBeenCalled();
  });

  it.each(['ping', '!other', '!pingpong'])(
    'counts %p as a normal message',
    async (content) => {
      await service.receive(message({ content }));
      expect(replyInDiscord).not.toHaveBeenCalled();
      expect(exp.count).toHaveBeenCalledTimes(1);
    },
  );

  it('counts a thread as the channel it belongs to', async () => {
    await service.receive({
      t: 'THREAD_CREATE',
      d: { id: 'thread', parent_id: 'lfg', guild_id: GUILD },
    });
    await service.receive(message({ channel_id: 'thread' }));
    expect(exp.count.mock.calls[0][2].channelId).toBe('lfg');
  });

  it.each([
    ['bots', { author: { id: '1', username: 'bot', bot: true } }],
    ['webhooks', { webhook_id: '5' }],
    ['system messages', { type: 7 }],
    ['direct messages', { guild_id: undefined }],
  ])('ignores %s', async (_, overrides) => {
    await service.receive(message(overrides));
    expect(exp.count).not.toHaveBeenCalled();
  });

  it('disconnects a server that removed the bot, but not during an outage', async () => {
    await service.receive({
      t: 'GUILD_DELETE',
      d: { id: GUILD, unavailable: true },
    });
    expect(bots.removedFromDiscord).not.toHaveBeenCalled();
    await service.receive({ t: 'GUILD_DELETE', d: { id: GUILD } });
    expect(bots.removedFromDiscord).toHaveBeenCalledWith([GUILD]);
  });

  it('registers its commands when it connects', async () => {
    bots.connectedGuilds.mockResolvedValue([]);
    await service.receive(ready);
    expect(registerDiscordCommands).toHaveBeenCalledWith('app');
  });

  it('still checks servers when commands can’t be registered', async () => {
    jest
      .mocked(registerDiscordCommands)
      .mockRejectedValueOnce(new Error('Discord is down'));
    bots.connectedGuilds.mockResolvedValue(['300000000000000002']);
    await service.receive(ready);
    expect(bots.removedFromDiscord).toHaveBeenCalledWith([
      '300000000000000002',
    ]);
  });

  it('disconnects servers that removed the bot while Orbis was off', async () => {
    bots.connectedGuilds.mockResolvedValue([GUILD, '300000000000000002']);
    await service.receive(ready);
    expect(bots.removedFromDiscord).toHaveBeenCalledWith([
      '300000000000000002',
    ]);
  });
});
