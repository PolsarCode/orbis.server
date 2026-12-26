import { ForbiddenException } from '@nestjs/common';
import { disconnectBot } from '../bots/bot-connections';
import { PresenceGateway } from '../friends/presence.gateway';
import { TwitchLiveService } from '../friends/twitch-live.service';
import { PrismaService } from '../prisma.service';
import { StorageService } from '../storage/storage.service';
import { CommunitiesService } from './communities.service';
import { ADMINISTRATOR } from './permissions';

jest.mock('../bots/bot-connections', () => ({
  ...jest.requireActual('../bots/bot-connections'),
  disconnectBot: jest.fn(() => Promise.resolve()),
}));

const OWNER = 1;
const ADMIN = 2;
const adminRole = [{ role: { permissions: ADMINISTRATOR } }];

describe('A community’s bot outside the Bot page', () => {
  const prisma = {
    membership: { findUnique: jest.fn(), findMany: jest.fn() },
    community: { update: jest.fn() },
    communityBot: { findUnique: jest.fn() },
    role: { findMany: jest.fn() },
    membershipRole: { deleteMany: jest.fn() },
    botAccess: { deleteMany: jest.fn() },
  };
  const service = new CommunitiesService(
    prisma as unknown as PrismaService,
    {} as StorageService,
    {
      stopCommunityLive: jest.fn(),
      isCommunityLive: () => false,
    } as unknown as PresenceGateway,
    {} as TwitchLiveService,
  );

  function admin(botAccess: object | null) {
    prisma.membership.findUnique.mockResolvedValue({
      community: { ownerId: OWNER },
      roles: adminRole,
      botAccess,
    });
  }

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.communityBot.findUnique.mockResolvedValue({
      discordGuildId: '9',
      twitchUserId: '10',
      twitchSubscriptionId: 'sub',
    });
  });

  it('shows the bot to the owner and allowed admins only', async () => {
    const membership = (id: number, ownerId: number, access: object) => ({
      community: { id, ownerId, showTwitchLive: false },
      roles: [],
      botAccess: null,
      ...access,
    });
    prisma.membership.findMany.mockResolvedValue([
      membership(1, ADMIN, {}),
      membership(2, OWNER, { roles: adminRole }),
      membership(3, OWNER, { roles: adminRole, botAccess: { userId: ADMIN } }),
      membership(4, OWNER, { botAccess: { userId: ADMIN } }),
    ]);

    const communities = await service.findForMember(ADMIN);
    expect(communities.map(({ canUseBot }) => canUseBot)).toEqual([
      true,
      false,
      true,
      false,
    ]);
  });

  it('stops admins without access from changing connections', async () => {
    admin(null);
    await expect(service.disconnectTwitch(ADMIN, 3)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      service.update(ADMIN, 3, { showTwitchLive: false }),
    ).rejects.toThrow(ForbiddenException);
    await expect(service.assertCanUseBot(ADMIN, 3)).rejects.toThrow(
      ForbiddenException,
    );
    expect(prisma.community.update).not.toHaveBeenCalled();
    expect(disconnectBot).not.toHaveBeenCalled();
  });

  it('disconnects it when someone with access changes the connection', async () => {
    admin({ userId: ADMIN });
    await service.disconnectTwitch(ADMIN, 3);
    expect(disconnectBot).toHaveBeenCalledWith(prisma, 3, 'twitch');
  });

  it('still lets admins without access change other settings', async () => {
    admin(null);
    prisma.community.update.mockResolvedValue({ id: 3 });
    await expect(
      service.update(ADMIN, 3, { name: 'Konoha' }),
    ).resolves.toMatchObject({ role: 'admin' });
  });

  it('takes access away with the admin role', async () => {
    prisma.membership.findUnique
      .mockResolvedValueOnce({ community: { ownerId: OWNER }, roles: [] })
      .mockResolvedValueOnce({
        community: { ownerId: OWNER },
        roles: adminRole,
      });
    prisma.role.findMany.mockResolvedValue([
      { id: 7, permissions: ADMINISTRATOR },
    ]);
    jest.spyOn(service, 'findMembers').mockResolvedValue([]);

    await service.setAdmin(OWNER, 3, ADMIN, false);
    expect(prisma.botAccess.deleteMany).toHaveBeenCalledWith({
      where: { userId: ADMIN, communityId: 3 },
    });
  });
});
