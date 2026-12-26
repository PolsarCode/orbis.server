import { ForbiddenException } from '@nestjs/common';
import { isAdministrator } from '../communities/permissions';
import { PrismaService } from '../prisma.service';

export function canUseBot(
  userId: number,
  ownerId: number,
  {
    roles,
    botAccess,
  }: {
    roles: { role: { permissions: bigint } }[];
    botAccess: object | null;
  },
) {
  return (
    ownerId === userId ||
    (Boolean(botAccess) &&
      roles.some(({ role }) => isAdministrator(role.permissions)))
  );
}

export async function assertBotAccess(
  prisma: PrismaService,
  userId: number,
  communityId: number,
) {
  const membership = await prisma.membership.findUnique({
    where: { userId_communityId: { userId, communityId } },
    select: {
      community: { select: { ownerId: true } },
      roles: { select: { role: { select: { permissions: true } } } },
      botAccess: { select: { userId: true } },
    },
  });
  if (
    !membership ||
    !canUseBot(userId, membership.community.ownerId, membership)
  ) {
    throw new ForbiddenException('You don’t have access to this bot');
  }
}
