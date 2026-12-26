import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { CreateCommunityDto } from './dto/create-community.dto';
import { UpdateRailLayoutDto } from './dto/update-rail-layout.dto';
import { SearchCommunitiesDto } from './dto/search-communities.dto';
import { ExploreCommunitiesDto } from './dto/explore-communities.dto';
import { UpdateCommunityDto } from './dto/update-community.dto';
import { ADMINISTRATOR, CommunityRole, isAdministrator } from './permissions';
import { MAX_INT } from './community-member.guard';
import {
  AuthProvider,
  Community as CommunityModel,
} from '../../prisma/generated/client';
import { assertBotAccess, canUseBot } from '../bots/bot-access';
import {
  connectionSelect,
  disconnectBot,
  releaseBot,
} from '../bots/bot-connections';
import { Author, author, presenceUser } from '../common/author';
import { StorageService } from '../storage/storage.service';
import {
  Device,
  PresenceGateway,
  PresenceStatus,
} from '../friends/presence.gateway';
import { NextStream, TwitchLiveService } from '../friends/twitch-live.service';
import { isHeadAdminAccount } from '../users/head-admin';
import { DiscordWidget, discordWidget } from './discord-widget';
import { deleteWebhook } from '../discord-channel/discord-webhook';
import { discussionCleanup } from '../comments/discussion-cleanup';
import { requireEstablishedAccount } from '../common/new-account';
import { isBanned, requireNotBanned } from './bans';
import { blockedWith } from '../safety/blocks';
import { windowRange } from '../common/weekly-window';

export type CommunityMember = {
  userId: number;
  username: string;
  name: string | null;
  avatarUrl: string | null;
  coverUrl: string | null;
  isVerified: boolean;
  online: boolean;
  status: PresenceStatus;
  device: Device | null;
  playing: string | null;
  twitchLogin: string | null;
  nickname: string | null;
  joinedAt: Date;
  isOwner: boolean;
  isAdmin: boolean;
};

export type CommunityWithRole = CommunityModel & {
  role: CommunityRole | null;
  banned?: boolean;
  memberCount?: number;
  live?: boolean;
  nextStream?: NextStream | null;
  discord?: DiscordWidget | null;
  showLibraryUpdates?: boolean;
  showChatActivity?: boolean;
  hasChatActivity?: boolean;
  hasLeaderboard?: boolean;
};

const roleRank: Record<CommunityRole, number> = {
  owner: 0,
  admin: 1,
  member: 2,
};

const communityImages = {
  icon: { field: 'iconUrl', folder: 'communities', maxSize: 512 },
  cover: { field: 'coverUrl', folder: 'covers', maxSize: 1600 },
  background: { field: 'backgroundUrl', folder: 'backgrounds', maxSize: 1920 },
} as const;

export type CommunityImage = keyof typeof communityImages;

export type CommunitySearchResult = {
  id: number;
  name: string;
  description: string | null;
  iconUrl: string | null;
  coverUrl: string | null;
  isVerified: boolean;
  memberCount: number;
  joined: boolean;
  members: Author[];
  mutuals: Author[];
  mutualCount: number;
};

export type CommunityWeekly = {
  id: number;
  name: string;
  description: string | null;
  iconUrl: string | null;
  coverUrl: string | null;
  isVerified: boolean;
  members: number;
  gained: number;
  startsAt: string;
  endsAt: string;
};

export const MAX_OWNED_COMMUNITIES = 10;
export const MAX_JOINED_COMMUNITIES = 50;

const MEMBER_PREVIEW = 5;
const MUTUAL_PREVIEW = 3;
export const EXPLORE_PAGE_SIZE = 20;
const FRIEND_PICKS = 6;

const searchSelect = (userId: number) =>
  ({
    id: true,
    name: true,
    description: true,
    iconUrl: true,
    coverUrl: true,
    isVerified: true,
    _count: { select: { memberships: true } },
    memberships: { where: { userId }, select: { userId: true } },
  }) as const;

type SearchRow = {
  id: number;
  name: string;
  description: string | null;
  iconUrl: string | null;
  coverUrl: string | null;
  isVerified: boolean;
  _count: { memberships: number };
  memberships: { userId: number }[];
};

export type RailItem =
  | { type: 'community'; communityId: number }
  | {
      type: 'folder';
      id: number;
      name: string | null;
      color: string | null;
      communityIds: number[];
    };

export function memberRole(
  userId: number,
  ownerId: number,
  roles: { role: { permissions: bigint } }[],
): CommunityRole {
  if (ownerId === userId) return 'owner';
  return roles.some(({ role }) => isAdministrator(role.permissions))
    ? 'admin'
    : 'member';
}

const rolePermissions = {
  select: { role: { select: { permissions: true } } },
} as const;

@Injectable()
export class CommunitiesService {
  constructor(
    private prisma: PrismaService,
    private storage: StorageService,
    private presence: PresenceGateway,
    private twitch: TwitchLiveService,
  ) {}

  async requireRoomToJoin(userId: number) {
    const joined = await this.prisma.membership.count({ where: { userId } });
    if (joined >= MAX_JOINED_COMMUNITIES) {
      throw new ForbiddenException(
        `You can be in up to ${MAX_JOINED_COMMUNITIES} communities. Leave one to join another`,
      );
    }
  }

  async create(
    ownerId: number,
    createCommunityDto: CreateCommunityDto,
  ): Promise<CommunityModel> {
    await requireEstablishedAccount(this.prisma, ownerId, 'create a community');
    const owned = await this.prisma.community.count({ where: { ownerId } });
    if (owned >= MAX_OWNED_COMMUNITIES) {
      throw new ForbiddenException(
        `You can own up to ${MAX_OWNED_COMMUNITIES} communities`,
      );
    }
    await this.requireRoomToJoin(ownerId);

    const position = await this.nextRailPosition(ownerId);

    return this.prisma.community.create({
      data: {
        name: createCommunityDto.name.trim(),
        isPublic: createCommunityDto.isPublic ?? false,
        description: createCommunityDto.description?.trim() || null,
        links: { ...createCommunityDto.links },
        ownerId,
        memberships: { create: { userId: ownerId, position } },
      },
    });
  }

  async findPublic(): Promise<
    Pick<
      CommunitySearchResult,
      'id' | 'name' | 'iconUrl' | 'coverUrl' | 'isVerified' | 'memberCount'
    >[]
  > {
    const communities = await this.prisma.community.findMany({
      where: { isPublic: true },
      orderBy: [{ memberships: { _count: 'desc' } }, { id: 'desc' }],
      select: {
        id: true,
        name: true,
        iconUrl: true,
        coverUrl: true,
        isVerified: true,
        _count: { select: { memberships: true } },
      },
    });
    const photos = ({ iconUrl, coverUrl }: (typeof communities)[number]) =>
      Number(Boolean(iconUrl)) + Number(Boolean(coverUrl));
    return communities
      .sort((a, b) => photos(b) - photos(a))
      .slice(0, 6)
      .map(({ _count, ...community }) => ({
        ...community,
        memberCount: _count.memberships,
      }));
  }

  async weekly(communityId: number, until: Date): Promise<CommunityWeekly> {
    const community =
      communityId >= 1 && communityId <= MAX_INT
        ? await this.prisma.community.findFirst({
            where: { id: communityId, isPublic: true },
            select: {
              id: true,
              name: true,
              description: true,
              iconUrl: true,
              coverUrl: true,
              isVerified: true,
              _count: { select: { memberships: true } },
            },
          })
        : null;
    if (!community) throw new NotFoundException('Community not found');

    const { startsAt, endsAt } = windowRange(until);
    const gained = await this.prisma.membership.count({
      where: { communityId, joinedAt: { gte: startsAt, lt: endsAt } },
    });
    const { _count, ...details } = community;
    return {
      ...details,
      members: _count.memberships,
      gained,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
    };
  }

  async topGrowing(
    until: Date,
    excludeIds: number[],
  ): Promise<{ id: number; gained: number } | null> {
    const { startsAt, endsAt } = windowRange(until);
    const joined = await this.prisma.membership.groupBy({
      by: ['communityId'],
      where: {
        joinedAt: { gte: startsAt, lt: endsAt },
        communityId: { notIn: excludeIds },
        community: { isPublic: true },
      },
      _count: { communityId: true },
    });
    const gained = Math.max(
      0,
      ...joined.map(({ _count }) => _count.communityId),
    );
    if (gained === 0) return null;

    const top = await this.prisma.community.findFirst({
      where: {
        id: {
          in: joined.flatMap(({ communityId, _count }) =>
            _count.communityId === gained ? [communityId] : [],
          ),
        },
      },
      orderBy: [{ memberships: { _count: 'desc' } }, { id: 'asc' }],
      select: { id: true },
    });
    return top && { id: top.id, gained };
  }

  async search(
    userId: number,
    { q }: SearchCommunitiesDto,
  ): Promise<CommunitySearchResult[]> {
    const query = q?.trim();
    const communities = await this.prisma.community.findMany({
      where: {
        isPublic: true,
        ...(query && {
          OR: [
            { name: { contains: query, mode: 'insensitive' } },
            { description: { contains: query, mode: 'insensitive' } },
          ],
        }),
      },
      orderBy: [{ memberships: { _count: 'desc' } }, { createdAt: 'desc' }],
      take: 20,
      select: searchSelect(userId),
    });
    return this.toSearchResults(userId, communities);
  }

  async explore(
    userId: number,
    { sort = 'popular', hideJoined }: ExploreCommunitiesDto,
    page: number,
  ): Promise<{ items: CommunitySearchResult[]; nextPage: number | null }> {
    const communities = await this.prisma.community.findMany({
      where: {
        isPublic: true,
        bans: { none: { userId } },
        ...(hideJoined === 'true' && { memberships: { none: { userId } } }),
      },
      orderBy:
        sort === 'newest'
          ? [{ createdAt: 'desc' }, { id: 'desc' }]
          : [{ memberships: { _count: 'desc' } }, { id: 'desc' }],
      skip: (page - 1) * EXPLORE_PAGE_SIZE,
      take: EXPLORE_PAGE_SIZE + 1,
      select: searchSelect(userId),
    });
    return {
      items: await this.toSearchResults(
        userId,
        communities.slice(0, EXPLORE_PAGE_SIZE),
      ),
      nextPage: communities.length > EXPLORE_PAGE_SIZE ? page + 1 : null,
    };
  }

  async friendPicks(userId: number): Promise<CommunitySearchResult[]> {
    const friendIds = await this.friendIds(userId);
    if (friendIds.length === 0) return [];
    const ranked = await this.prisma.membership.groupBy({
      by: ['communityId'],
      where: {
        userId: { in: friendIds },
        community: {
          isPublic: true,
          memberships: { none: { userId } },
          bans: { none: { userId } },
        },
      },
      _count: { userId: true },
      orderBy: [{ _count: { userId: 'desc' } }, { communityId: 'desc' }],
      take: FRIEND_PICKS,
    });
    if (ranked.length === 0) return [];
    const ids = ranked.map(({ communityId }) => communityId);
    const communities = await this.prisma.community.findMany({
      where: { id: { in: ids } },
      select: searchSelect(userId),
    });
    const ordered = ids.flatMap((id) => {
      const community = communities.find((row) => row.id === id);
      return community ? [community] : [];
    });
    return this.toSearchResults(userId, ordered, friendIds);
  }

  private async friendIds(userId: number) {
    const friendships = await this.prisma.friendship.findMany({
      where: {
        status: 'accepted',
        OR: [{ requesterId: userId }, { addresseeId: userId }],
      },
      select: { requesterId: true, addresseeId: true },
    });
    return friendships.map(({ requesterId, addresseeId }) =>
      requesterId === userId ? addresseeId : requesterId,
    );
  }

  private async toSearchResults(
    userId: number,
    communities: SearchRow[],
    knownFriendIds?: number[],
  ): Promise<CommunitySearchResult[]> {
    if (communities.length === 0) return [];
    const ids = communities.map(({ id }) => id);

    const [previews, friendIds] = await Promise.all([
      Promise.all(
        ids.map((communityId) =>
          this.prisma.membership.findMany({
            where: { communityId },
            orderBy: { joinedAt: 'asc' },
            take: MEMBER_PREVIEW,
            select: { user: author },
          }),
        ),
      ),
      knownFriendIds ?? this.friendIds(userId),
    ]);
    const friendMemberships =
      friendIds.length === 0
        ? []
        : await this.prisma.membership.findMany({
            where: { communityId: { in: ids }, userId: { in: friendIds } },
            orderBy: { joinedAt: 'asc' },
            select: { communityId: true, user: author },
          });

    return communities.map(
      (
        {
          id,
          name,
          description,
          iconUrl,
          coverUrl,
          isVerified,
          _count,
          memberships,
        },
        index,
      ) => {
        const mutuals = friendMemberships
          .filter(({ communityId }) => communityId === id)
          .map(({ user }) => user);
        return {
          id,
          name,
          description,
          iconUrl,
          coverUrl,
          isVerified,
          memberCount: _count.memberships,
          joined: memberships.length > 0,
          members: previews[index].map(({ user }) => user),
          mutuals: mutuals.slice(0, MUTUAL_PREVIEW),
          mutualCount: mutuals.length,
        };
      },
    );
  }

  async join(userId: number, communityId: number): Promise<CommunityModel> {
    const community =
      communityId >= 1 && communityId <= MAX_INT
        ? await this.prisma.community.findUnique({ where: { id: communityId } })
        : null;

    if (!community?.isPublic) {
      throw new NotFoundException('Community not found');
    }

    if (!(await this.roleOf(userId, communityId))) {
      await requireNotBanned(this.prisma, userId, communityId);
      await this.requireRoomToJoin(userId);
    }
    const position = await this.nextRailPosition(userId);
    await this.prisma.membership.upsert({
      where: { userId_communityId: { userId, communityId } },
      create: { userId, communityId, position },
      update: {},
    });

    return community;
  }

  async leave(userId: number, communityId: number): Promise<void> {
    const community =
      communityId >= 1 && communityId <= MAX_INT
        ? await this.prisma.community.findUnique({
            where: { id: communityId },
            select: { ownerId: true },
          })
        : null;
    if (!community) throw new NotFoundException('Community not found');
    if (community.ownerId === userId) {
      throw new BadRequestException(
        'You own this community, so you can’t leave it. Delete it in its settings instead',
      );
    }

    const { count } = await this.prisma.membership.deleteMany({
      where: { userId, communityId },
    });
    if (count === 0) {
      throw new NotFoundException('You’re not a member of this community');
    }
  }

  async findForMember(userId: number): Promise<
    (CommunityModel & {
      live: boolean;
      role: CommunityRole;
      canUseBot: boolean;
    })[]
  > {
    const memberships = await this.prisma.membership.findMany({
      where: { userId },
      orderBy: [{ position: 'asc' }, { joinedAt: 'asc' }],
      include: {
        community: true,
        roles: rolePermissions,
        botAccess: { select: { userId: true } },
      },
    });

    return memberships.map(({ community, roles, botAccess }) => ({
      ...community,
      canUseBot: canUseBot(userId, community.ownerId, { roles, botAccess }),
      role: memberRole(userId, community.ownerId, roles),
      live:
        community.showTwitchLive && this.presence.isCommunityLive(community.id),
    }));
  }

  setNickname(userId: number, communityId: number, nickname: string | null) {
    return this.prisma.membership.update({
      where: { userId_communityId: { userId, communityId } },
      data: { nickname: nickname?.trim() || null },
      select: { nickname: true },
    });
  }

  setShowLibraryUpdates(
    userId: number,
    communityId: number,
    showLibraryUpdates: boolean,
  ) {
    return this.prisma.membership.update({
      where: { userId_communityId: { userId, communityId } },
      data: { showLibraryUpdates },
      select: { showLibraryUpdates: true },
    });
  }

  setShowChatActivity(
    userId: number,
    communityId: number,
    showChatActivity: boolean,
  ) {
    return this.prisma.membership.update({
      where: { userId_communityId: { userId, communityId } },
      data: { showChatActivity },
      select: { showChatActivity: true },
    });
  }

  async assertCanManage(userId: number, communityId: number) {
    await this.requireRole(userId, communityId, 'admin');
  }

  async connectTwitch(
    userId: number,
    communityId: number,
    channel: { id: string; login: string },
  ) {
    await this.requireRole(userId, communityId, 'admin');
    await this.releaseBot(userId, communityId, 'twitch', channel.id);
    await this.prisma.community.update({
      where: { id: communityId },
      data: { twitchUserId: channel.id, twitchLogin: channel.login },
    });
  }

  async connectDiscord(
    userId: number,
    communityId: number,
    server: { id: string; name: string },
  ): Promise<DiscordWidget> {
    await this.requireRole(userId, communityId, 'admin');
    await this.releaseBot(userId, communityId, 'discord', server.id);
    await this.prisma.community.update({
      where: { id: communityId },
      data: { discordGuildId: server.id, discordGuildName: server.name },
    });
    return discordWidget(server.id);
  }

  async unfinishedDiscord(
    userId: number,
  ): Promise<{ id: number; name: string; discordGuildName: string | null }[]> {
    const memberships = await this.prisma.membership.findMany({
      where: { userId, community: { discordGuildId: { not: null } } },
      select: {
        community: {
          select: {
            id: true,
            name: true,
            discordGuildId: true,
            discordGuildName: true,
          },
        },
      },
    });

    const unfinished = await Promise.all(
      memberships.map(async ({ community }) => {
        const role = await this.roleOf(userId, community.id);
        if (role !== 'owner' && role !== 'admin') return null;
        const { online } = await discordWidget(community.discordGuildId!);
        if (online !== null) return null;
        return {
          id: community.id,
          name: community.name,
          discordGuildName: community.discordGuildName,
        };
      }),
    );

    return unfinished.filter((community) => community !== null);
  }

  async disconnectDiscord(userId: number, communityId: number) {
    await this.requireRole(userId, communityId, 'admin');
    await this.releaseBot(userId, communityId, 'discord');
    await this.prisma.community.update({
      where: { id: communityId },
      data: { discordGuildId: null, discordGuildName: null },
    });
  }

  async disconnectTwitch(userId: number, communityId: number) {
    await this.requireRole(userId, communityId, 'admin');
    await this.releaseBot(userId, communityId, 'twitch');
    await this.prisma.community.update({
      where: { id: communityId },
      data: { twitchUserId: null, twitchLogin: null },
    });
    await this.presence.stopCommunityLive(communityId);
  }

  private async releaseBot(
    userId: number,
    communityId: number,
    platform: AuthProvider,
    keepId?: string,
  ) {
    const bot = await this.prisma.communityBot.findUnique({
      where: { communityId },
      select: connectionSelect,
    });
    const current =
      platform === 'discord' ? bot?.discordGuildId : bot?.twitchUserId;
    if (!current || current === keepId) return;
    await assertBotAccess(this.prisma, userId, communityId);
    await disconnectBot(this.prisma, communityId, platform);
  }

  async nextRailPosition(userId: number): Promise<number> {
    const [memberships, folders] = await Promise.all([
      this.prisma.membership.aggregate({
        where: { userId, folderId: null },
        _max: { position: true },
      }),
      this.prisma.railFolder.aggregate({
        where: { userId },
        _max: { position: true },
      }),
    ]);

    return (
      Math.max(memberships._max.position ?? -1, folders._max.position ?? -1) + 1
    );
  }

  async railLayout(userId: number): Promise<RailItem[]> {
    const [memberships, folders] = await Promise.all([
      this.prisma.membership.findMany({
        where: { userId },
        orderBy: [{ position: 'asc' }, { joinedAt: 'asc' }],
        select: { communityId: true, folderId: true, position: true },
      }),
      this.prisma.railFolder.findMany({
        where: { userId },
        orderBy: { position: 'asc' },
      }),
    ]);

    const entries = [
      ...memberships
        .filter(({ folderId }) => folderId === null)
        .map(({ communityId, position }) => ({
          position,
          item: { type: 'community', communityId } as RailItem,
        })),
      ...folders.flatMap((folder) => {
        const communityIds = memberships
          .filter(({ folderId }) => folderId === folder.id)
          .map(({ communityId }) => communityId);
        return communityIds.length === 0
          ? []
          : [
              {
                position: folder.position,
                item: {
                  type: 'folder',
                  id: folder.id,
                  name: folder.name,
                  color: folder.color,
                  communityIds,
                } as RailItem,
              },
            ];
      }),
    ];

    return entries
      .sort((a, b) => a.position - b.position)
      .map(({ item }) => item);
  }

  async updateRailLayout(
    userId: number,
    { items }: UpdateRailLayoutDto,
  ): Promise<RailItem[]> {
    const [memberships, folders] = await Promise.all([
      this.prisma.membership.findMany({
        where: { userId },
        select: { communityId: true },
      }),
      this.prisma.railFolder.findMany({
        where: { userId },
        select: { id: true },
      }),
    ]);
    const memberOf = new Set(memberships.map(({ communityId }) => communityId));
    const ownFolders = new Set(folders.map(({ id }) => id));
    const listed = items.flatMap((item) =>
      item.folder ? item.folder.communityIds : [item.communityId],
    );

    if (
      items.some(
        (item) =>
          (item.folder === undefined) === (item.communityId === undefined),
      )
    ) {
      throw new BadRequestException(
        'Each item must be either a community or a folder',
      );
    }
    if (
      listed.length !== memberOf.size ||
      new Set(listed).size !== listed.length ||
      listed.some((id) => id === undefined || !memberOf.has(id))
    ) {
      throw new BadRequestException(
        'The layout must list each of your communities exactly once',
      );
    }
    if (
      items.some(
        ({ folder }) => folder?.id !== undefined && !ownFolders.has(folder.id),
      )
    ) {
      throw new BadRequestException('Folder not found');
    }

    const kept = new Set(
      items.flatMap(({ folder }) =>
        folder?.id !== undefined && folder.communityIds.length > 0
          ? [folder.id]
          : [],
      ),
    );

    await this.prisma.$transaction(async (tx) => {
      await tx.railFolder.deleteMany({
        where: { userId, id: { notIn: [...kept] } },
      });

      for (const [position, item] of items.entries()) {
        if (item.communityId !== undefined) {
          await tx.membership.update({
            where: {
              userId_communityId: { userId, communityId: item.communityId },
            },
            data: { position, folderId: null },
          });
          continue;
        }

        const { id, name, color, communityIds } = item.folder!;
        if (communityIds.length === 0) continue;

        const data = {
          name: name?.trim() || null,
          color: color?.toLowerCase() ?? null,
          position,
        };
        const folder =
          id === undefined
            ? await tx.railFolder.create({ data: { ...data, userId } })
            : await tx.railFolder.update({ where: { id }, data });

        for (const [index, communityId] of communityIds.entries()) {
          await tx.membership.update({
            where: { userId_communityId: { userId, communityId } },
            data: { position: index, folderId: folder.id },
          });
        }
      }
    });

    return this.railLayout(userId);
  }

  async findMembers(
    viewerId: number,
    communityId: number,
  ): Promise<CommunityMember[]> {
    const community = await this.prisma.community.findUnique({
      where: { id: communityId },
      select: {
        ownerId: true,
        memberships: {
          orderBy: { joinedAt: 'asc' },
          select: {
            nickname: true,
            joinedAt: true,
            user: presenceUser,
            roles: rolePermissions,
          },
        },
      },
    });

    if (!community) return [];
    const blocked = await blockedWith(
      this.prisma,
      viewerId,
      community.memberships.map(({ user }) => user.id),
    );

    return community.memberships
      .map(({ nickname, joinedAt, user, roles }) => {
        const isOwner = user.id === community.ownerId;
        const shown = blocked.has(user.id)
          ? { ...user, appearOffline: true }
          : user;
        return {
          userId: user.id,
          username: user.username,
          name: user.name,
          avatarUrl: user.avatarUrl,
          coverUrl: user.coverUrl,
          isVerified: user.isVerified,
          online: !shown.appearOffline && this.presence.isOnline(user.id),
          status: this.presence.statusOf(user.id, shown),
          device: this.presence.deviceOf(user.id, shown),
          playing: this.presence.playingOf(user.id, shown),
          twitchLogin: this.presence.twitchOf(user.id, shown),
          nickname,
          joinedAt,
          isOwner,
          isAdmin:
            !isOwner &&
            roles.some(({ role }) => isAdministrator(role.permissions)),
        };
      })
      .sort(
        (a, b) =>
          roleRank[a.isOwner ? 'owner' : a.isAdmin ? 'admin' : 'member'] -
          roleRank[b.isOwner ? 'owner' : b.isAdmin ? 'admin' : 'member'],
      );
  }

  async findOne(userId: number, id: number): Promise<CommunityWithRole | null> {
    const [community, role, membership, banned] = await Promise.all([
      this.prisma.community.findUnique({
        where: { id },
        include: { _count: { select: { memberships: true } } },
      }),
      this.roleOf(userId, id),
      this.prisma.membership.findUnique({
        where: { userId_communityId: { userId, communityId: id } },
        select: { showLibraryUpdates: true, showChatActivity: true },
      }),
      isBanned(this.prisma, userId, id),
    ]);
    if (!community || (!role && !community.isPublic)) return null;

    const { _count, ...rest } = community;
    const showLive = rest.showTwitchLive && rest.twitchUserId;
    const [nextStream, discord, chat] = await Promise.all([
      showLive ? this.twitch.nextStream(rest.twitchUserId!) : null,
      rest.discordGuildId ? discordWidget(rest.discordGuildId) : null,
      this.chatFeatures(id),
    ]);
    const manages = role === 'owner' || role === 'admin';
    return {
      ...rest,
      role,
      memberCount: _count.memberships,
      live: Boolean(showLive) && this.presence.isCommunityLive(id),
      nextStream,
      ...chat,
      discord:
        discord && !manages
          ? {
              online: rest.showDiscordOnline ? discord.online : null,
              inviteUrl: rest.showDiscordInvite ? discord.inviteUrl : null,
            }
          : discord,
      ...(role && {
        showLibraryUpdates: membership?.showLibraryUpdates,
        showChatActivity: membership?.showChatActivity,
      }),
      ...(banned && { banned }),
    };
  }

  private async chatFeatures(communityId: number) {
    const [bot, activity, exp] = await Promise.all([
      this.prisma.communityBot.findUnique({
        where: { communityId },
        select: { discordGuildId: true, twitchUserId: true, expEnabled: true },
      }),
      this.prisma.chatActivity.findFirst({
        where: { communityId },
        select: { communityId: true },
      }),
      this.prisma.memberExp.findFirst({
        where: { communityId },
        select: { communityId: true },
      }),
    ]);
    const connected = Boolean(bot?.discordGuildId || bot?.twitchUserId);
    return {
      hasChatActivity: connected || Boolean(activity),
      hasLeaderboard: (connected && bot!.expEnabled) || Boolean(exp),
    };
  }

  async roleOf(
    userId: number,
    communityId: number,
  ): Promise<CommunityRole | null> {
    const membership = await this.prisma.membership.findUnique({
      where: { userId_communityId: { userId, communityId } },
      select: {
        community: { select: { ownerId: true } },
        roles: rolePermissions,
      },
    });

    if (!membership) return null;
    return memberRole(userId, membership.community.ownerId, membership.roles);
  }

  private async requireRole(
    userId: number,
    communityId: number,
    required: 'owner' | 'admin',
  ) {
    const role = await this.roleOf(userId, communityId);
    if (!role || roleRank[role] > roleRank[required]) {
      throw new ForbiddenException(
        required === 'owner'
          ? 'Only the owner can do this'
          : 'Only admins can do this',
      );
    }
    return role;
  }

  async update(
    userId: number,
    communityId: number,
    {
      name,
      isPublic,
      description,
      links,
      showTwitchLive,
      showTwitchClips,
      showDiscordOnline,
      showDiscordInvite,
    }: UpdateCommunityDto,
  ): Promise<CommunityWithRole> {
    const role = await this.requireRole(userId, communityId, 'admin');
    const community = await this.prisma.community.update({
      where: { id: communityId },
      data: {
        name: name?.trim(),
        isPublic,
        description:
          description === undefined ? undefined : description.trim() || null,
        links: links && { ...links },
        showTwitchLive,
        showTwitchClips,
        showDiscordOnline,
        showDiscordInvite,
      },
    });
    if (showTwitchLive === false) {
      await this.presence.stopCommunityLive(communityId);
    }

    return { ...community, role };
  }

  async setVerified(
    headAdminId: number,
    communityId: number,
    isVerified: boolean,
  ): Promise<{ isVerified: boolean }> {
    if (!(await isHeadAdminAccount(this.prisma, headAdminId))) {
      throw new ForbiddenException(
        'Only the head admin can verify communities',
      );
    }

    const community =
      communityId >= 1 && communityId <= MAX_INT
        ? await this.prisma.community.findUnique({
            where: { id: communityId },
            select: { id: true },
          })
        : null;
    if (!community) throw new NotFoundException('Community not found');

    await this.prisma.community.update({
      where: { id: communityId },
      data: { isVerified },
    });
    return { isVerified };
  }

  async updateImage(
    userId: number,
    communityId: number,
    image: CommunityImage,
    file: Buffer,
  ): Promise<CommunityWithRole> {
    await this.requireRole(userId, communityId, 'admin');
    const { folder, maxSize } = communityImages[image];
    const { url } = await this.storage.uploadImage(file, folder, maxSize);
    return this.replaceImage(userId, communityId, image, url);
  }

  async removeImage(
    userId: number,
    communityId: number,
    image: CommunityImage,
  ): Promise<CommunityWithRole> {
    await this.requireRole(userId, communityId, 'admin');
    return this.replaceImage(userId, communityId, image, null);
  }

  async remove(userId: number, communityId: number): Promise<void> {
    await this.requireRole(userId, communityId, 'owner');
    const webhooks = {
      where: { communityId },
      select: { webhookId: true, webhookToken: true },
    };
    const channels = (
      await Promise.all([
        this.prisma.discordChannel.findUnique(webhooks),
        this.prisma.discordChartChannel.findUnique(webhooks),
      ])
    ).filter((channel) => channel !== null);
    const bot = await this.prisma.communityBot.findUnique({
      where: { communityId },
      select: connectionSelect,
    });
    const postIds = (
      await this.prisma.post.findMany({
        where: { communityId },
        select: { id: true },
      })
    ).map(({ id }) => id);
    const commentIds = (
      await this.prisma.comment.findMany({
        where: { commentableType: 'post', commentableId: { in: postIds } },
        select: { id: true },
      })
    ).map(({ id }) => id);
    const forumPostIds = (
      await this.prisma.forumPost.findMany({
        where: { communityId },
        select: { id: true },
      })
    ).map(({ id }) => id);
    const link = `/communities/${communityId}`;
    const operations = [
      ...(await discussionCleanup(this.prisma, 'post', postIds)),
      this.prisma.like.deleteMany({
        where: { likeableType: 'forum_post', likeableId: { in: forumPostIds } },
      }),
      this.prisma.contentReport.deleteMany({
        where: {
          OR: [
            { targetType: 'community', targetId: communityId },
            { targetType: 'post', targetId: { in: postIds } },
            { targetType: 'comment', targetId: { in: commentIds } },
            { targetType: 'forum_post', targetId: { in: forumPostIds } },
          ],
        },
      }),
      this.prisma.notification.deleteMany({
        where: {
          OR: [
            { link },
            { link: { startsWith: `${link}?` } },
            { link: { startsWith: `${link}/` } },
          ],
        },
      }),
    ];
    const [community] = await this.prisma.$transaction([
      this.prisma.community.delete({ where: { id: communityId } }),
      ...operations,
    ]);
    for (const channel of channels) {
      await deleteWebhook({
        id: channel.webhookId,
        token: channel.webhookToken,
      }).catch(() => {});
    }
    if (bot) {
      await releaseBot(bot, 'discord');
      await releaseBot(bot, 'twitch');
    }
    await this.storage.deleteUrl(community.iconUrl);
    await this.storage.deleteUrl(community.coverUrl);
    await this.storage.deleteUrl(community.backgroundUrl);
  }

  private async replaceImage(
    userId: number,
    communityId: number,
    image: CommunityImage,
    url: string | null,
  ): Promise<CommunityWithRole> {
    const { field } = communityImages[image];
    const previous = await this.prisma.community.findUnique({
      where: { id: communityId },
      select: { iconUrl: true, coverUrl: true, backgroundUrl: true },
    });
    await this.prisma.community.update({
      where: { id: communityId },
      data: { [field]: url },
    });
    await this.storage.deleteUrl(previous?.[field] ?? null);

    return (await this.findOne(userId, communityId))!;
  }

  async setAdmin(
    userId: number,
    communityId: number,
    targetId: number,
    isAdmin: boolean,
  ): Promise<CommunityMember[]> {
    await this.requireRole(userId, communityId, 'owner');

    const targetRole =
      targetId >= 1 && targetId <= MAX_INT
        ? await this.roleOf(targetId, communityId)
        : null;
    if (!targetRole) throw new NotFoundException('Member not found');
    if (targetRole === 'owner') {
      throw new BadRequestException('The owner is always an admin');
    }

    const adminRoleIds = (
      await this.prisma.role.findMany({
        where: { communityId },
        select: { id: true, permissions: true },
      })
    )
      .filter(({ permissions }) => isAdministrator(permissions))
      .map(({ id }) => id);

    if (isAdmin) {
      const roleId =
        adminRoleIds[0] ??
        (
          await this.prisma.role.create({
            data: { communityId, name: 'Admin', permissions: ADMINISTRATOR },
          })
        ).id;
      await this.prisma.membershipRole.upsert({
        where: {
          userId_communityId_roleId: { userId: targetId, communityId, roleId },
        },
        create: { userId: targetId, communityId, roleId },
        update: {},
      });
    } else {
      await this.prisma.membershipRole.deleteMany({
        where: { userId: targetId, communityId, roleId: { in: adminRoleIds } },
      });
      await this.prisma.botAccess.deleteMany({
        where: { userId: targetId, communityId },
      });
    }

    return this.findMembers(userId, communityId);
  }
}
