import { discordOnline } from '../bots/discord-rest';
import { discordStatus } from './discord-status';

jest.mock('../bots/discord-rest', () => ({ discordOnline: jest.fn() }));

describe('discordStatus', () => {
  beforeEach(() => jest.mocked(discordOnline).mockReset());

  afterEach(() => jest.useRealTimers());

  it('counts through the bot and remembers the count for two minutes', async () => {
    jest.useFakeTimers();
    jest.mocked(discordOnline).mockResolvedValue(40);
    const status = { online: 40, inviteUrl: 'https://discord.gg/orbis' };

    await expect(discordStatus('1', status.inviteUrl)).resolves.toEqual(status);
    await expect(discordStatus('1', null)).resolves.toEqual({
      online: 40,
      inviteUrl: null,
    });
    expect(discordOnline).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(2 * 60 * 1000 + 1);
    await discordStatus('1', null);
    expect(discordOnline).toHaveBeenCalledTimes(2);
  });

  it('keeps the invite when Discord can’t be reached', async () => {
    jest.mocked(discordOnline).mockRejectedValue(new Error('timeout'));

    await expect(
      discordStatus('2', 'https://discord.gg/orbis'),
    ).resolves.toEqual({
      online: null,
      inviteUrl: 'https://discord.gg/orbis',
    });
  });
});
