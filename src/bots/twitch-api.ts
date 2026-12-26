import { OAUTH_TIMEOUT_MS } from '../auth/oauth/oauth-providers';
import { TwitchAppToken, twitchCredentials } from '../common/twitch-app-token';

const SUBSCRIPTIONS = '/eventsub/subscriptions';
const CHAT_MESSAGE = 'channel.chat.message';

const subscriptionToken = new TwitchAppToken();

type Subscription = {
  id: string;
  type: string;
  condition: { broadcaster_user_id?: string; user_id?: string };
};

export async function helix(
  appToken: TwitchAppToken,
  path: string,
  method: 'GET' | 'POST' | 'DELETE',
  body?: object,
) {
  const credentials = twitchCredentials();
  if (!credentials) throw new Error('Twitch isn’t set up');

  const response = await fetch(`https://api.twitch.tv/helix${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${await appToken.get(credentials)}`,
      'Client-Id': credentials.clientId,
      'Content-Type': 'application/json',
    },
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
  });
  if (response.status === 401) appToken.clear();
  return response;
}

export function twitchBotReady() {
  return Boolean(
    twitchCredentials() &&
    process.env.TWITCH_BOT_USER_ID &&
    process.env.TWITCH_EVENTSUB_SECRET &&
    process.env.SERVER_URL,
  );
}

export async function subscribeToTwitchChat(channelId: string) {
  const condition = {
    broadcaster_user_id: channelId,
    user_id: process.env.TWITCH_BOT_USER_ID,
  };
  const existing = await helix(
    subscriptionToken,
    `${SUBSCRIPTIONS}?user_id=${channelId}`,
    'GET',
  );
  if (!existing.ok) throw new Error(`Twitch answered ${existing.status}`);
  const { data } = (await existing.json()) as { data: Subscription[] };
  for (const { id, type, condition: current } of data) {
    if (
      type === CHAT_MESSAGE &&
      current.broadcaster_user_id === condition.broadcaster_user_id &&
      current.user_id === condition.user_id
    ) {
      await unsubscribeFromTwitchChat(id);
    }
  }

  const response = await helix(subscriptionToken, SUBSCRIPTIONS, 'POST', {
    type: CHAT_MESSAGE,
    version: '1',
    condition,
    transport: {
      method: 'webhook',
      callback: `${process.env.SERVER_URL}/twitch/events`,
      secret: process.env.TWITCH_EVENTSUB_SECRET,
    },
  });
  if (!response.ok) throw new Error(`Twitch answered ${response.status}`);
  const { data: created } = (await response.json()) as { data: Subscription[] };
  return created[0].id;
}

export async function unsubscribeFromTwitchChat(subscriptionId: string) {
  const response = await helix(
    subscriptionToken,
    `${SUBSCRIPTIONS}?id=${encodeURIComponent(subscriptionId)}`,
    'DELETE',
  );
  if (!response.ok && response.status !== 404) {
    throw new Error(`Twitch answered ${response.status}`);
  }
}
