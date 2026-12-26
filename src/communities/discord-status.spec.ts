import {
  createInvite,
  discordOnline,
  inviteExists,
} from '../bots/discord-rest';
import { PrismaService } from '../prisma.service';
import { discordStatus } from './discord-status';

jest.mock('../bots/discord-rest', () => ({
  createInvite: jest.fn(),
  discordOnline: jest.fn(),
  inviteExists: jest.fn(),
}));

const OLD = 'https://discord.gg/old';
const NEW = 'https://discord.gg/new';

describe('discordStatus', () => {
  const updateMany = jest.fn();
  const prisma = {
    communityBot: { updateMany },
  } as unknown as PrismaService;
  let communityId = 0;

  const status = (discordInviteUrl: string | null) =>
    discordStatus(prisma, String(communityId), {
      communityId,
      discordInviteChannelId: '77',
      discordInviteUrl,
    });

  beforeEach(() => {
    jest.resetAllMocks();
    communityId += 1;
    jest.mocked(discordOnline).mockResolvedValue(40);
    jest.mocked(inviteExists).mockResolvedValue(true);
  });

  afterEach(() => jest.useRealTimers());

  it('counts through the bot and remembers the count for two minutes', async () => {
    jest.useFakeTimers();

    await expect(status(OLD)).resolves.toEqual({ online: 40, inviteUrl: OLD });
    await expect(status(null)).resolves.toEqual({
      online: 40,
      inviteUrl: null,
    });
    expect(discordOnline).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(2 * 60 * 1000 + 1);
    await status(null);
    expect(discordOnline).toHaveBeenCalledTimes(2);
  });

  it('keeps the invite when Discord can’t be reached', async () => {
    jest.mocked(discordOnline).mockRejectedValue(new Error('timeout'));
    jest.mocked(inviteExists).mockRejectedValue(new Error('timeout'));

    await expect(status(OLD)).resolves.toEqual({
      online: null,
      inviteUrl: OLD,
    });
    expect(createInvite).not.toHaveBeenCalled();
  });

  it('checks the invite once every ten minutes', async () => {
    jest.useFakeTimers();
    await Promise.all([status(OLD), status(OLD)]);
    await status(OLD);
    expect(inviteExists).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(10 * 60 * 1000 + 1);
    await status(OLD);
    expect(inviteExists).toHaveBeenCalledTimes(2);
    expect(createInvite).not.toHaveBeenCalled();
  });

  it('makes a new invite in the same channel when it was deleted', async () => {
    jest.mocked(inviteExists).mockResolvedValue(false);
    jest.mocked(createInvite).mockResolvedValue(NEW);

    await expect(status(OLD)).resolves.toMatchObject({ inviteUrl: NEW });
    expect(createInvite).toHaveBeenCalledWith('77');
    expect(updateMany).toHaveBeenCalledWith({
      where: {
        communityId,
        discordInviteChannelId: '77',
        discordInviteUrl: OLD,
      },
      data: { discordInviteUrl: NEW },
    });
  });

  it('hides the invite when a new one can’t be made', async () => {
    jest.mocked(inviteExists).mockResolvedValue(false);
    jest.mocked(createInvite).mockRejectedValue(new Error('Unknown Channel'));

    await expect(status(OLD)).resolves.toMatchObject({ inviteUrl: null });
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('checks nothing when no invite is set', async () => {
    await expect(status(null)).resolves.toMatchObject({ inviteUrl: null });
    expect(inviteExists).not.toHaveBeenCalled();
  });
});
