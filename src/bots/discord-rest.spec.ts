import { DiscordAPIError, REST } from '@discordjs/rest';
import {
  createChannelWebhook,
  createInvite,
  discordBotCanPost,
  discordBotReadsText,
  discordOnline,
  inviteExists,
} from './discord-rest';

describe('Discord requests', () => {
  const get = jest.spyOn(REST.prototype, 'get');
  const post = jest.spyOn(REST.prototype, 'post');
  const token = process.env.DISCORD_BOT_TOKEN;

  beforeEach(() => {
    get.mockReset();
    post.mockReset();
    process.env.DISCORD_BOT_TOKEN = 'test-token';
  });

  afterAll(() => {
    jest.restoreAllMocks();
    if (token === undefined) delete process.env.DISCORD_BOT_TOKEN;
    else process.env.DISCORD_BOT_TOKEN = token;
  });

  const query = () => String(get.mock.calls[0][1]?.query);

  it('reads how many people are online', async () => {
    get.mockResolvedValue({ id: '900', approximate_presence_count: 12 });
    await expect(discordOnline('900')).resolves.toBe(12);
    expect(get.mock.calls[0][0]).toBe('/guilds/900');
    expect(query()).toBe('with_counts=true');
  });

  it.each([
    ['8', true],
    ['536871937', true],
    ['1024', false],
  ])('checks permissions %s', async (permissions, allowed) => {
    get.mockResolvedValue([{ id: '900', permissions }]);
    await expect(discordBotCanPost('900')).resolves.toBe(allowed);
    expect(query()).toBe('after=899&limit=1');
  });

  it('creates webhooks and invites that don’t expire', async () => {
    post.mockResolvedValueOnce({
      id: '1',
      token: 't',
      guild_id: '900',
      channel_id: '66',
    });
    await expect(createChannelWebhook('66')).resolves.toEqual({
      id: '1',
      token: 't',
      guildId: '900',
      channelId: '66',
    });
    post.mockResolvedValueOnce({ code: 'abc' });
    await expect(createInvite('66')).resolves.toBe('https://discord.gg/abc');
    expect(post).toHaveBeenLastCalledWith('/channels/66/invites', {
      body: { max_age: 0, max_uses: 0 },
    });
  });

  it.each([
    [1 << 18, true],
    [1 << 19, true],
    [1 << 15, false],
    [undefined, false],
  ])(
    'reads message text only when Discord allows it: %p',
    async (flags, reads) => {
      get.mockResolvedValue({ flags });
      await expect(discordBotReadsText()).resolves.toBe(reads);
    },
  );

  it('knows a deleted invite from a failed check', async () => {
    const failure = (code: number, status: number) =>
      new DiscordAPIError(
        { code, message: 'Failed' },
        code,
        status,
        'GET',
        'https://discord.com/api/v10/invites/abc',
        {},
      );

    get.mockResolvedValueOnce({ code: 'abc' });
    await expect(inviteExists('https://discord.gg/abc')).resolves.toBe(true);
    expect(get.mock.calls[0][0]).toBe('/invites/abc');

    get.mockRejectedValueOnce(failure(10006, 404));
    await expect(inviteExists('https://discord.gg/abc')).resolves.toBe(false);

    get.mockRejectedValueOnce(failure(0, 500));
    await expect(inviteExists('https://discord.gg/abc')).rejects.toThrow();
  });
});
