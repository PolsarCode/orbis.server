import {
  TwitchAppToken,
  twitchCredentials,
} from '../../src/common/twitch-app-token';

const ID = 'https://id.twitch.tv/oauth2';
const HELIX = 'https://api.twitch.tv/helix';

const callback = process.argv[2];
const secret = process.env.TWITCH_EVENTSUB_SECRET;
const credentials = twitchCredentials();

async function authorize(who: string, scopes: string) {
  const { clientId, clientSecret } = credentials!;
  const start = await fetch(`${ID}/device`, {
    method: 'POST',
    body: new URLSearchParams({ client_id: clientId, scopes }),
  });
  if (!start.ok) throw new Error(`Twitch answered ${start.status}`);
  const device = await start.json();
  console.log(
    `\n👉 Signed in to Twitch as ${who}, open:\n${device.verification_uri}`,
  );

  const deadline = Date.now() + device.expires_in * 1000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, device.interval * 1000));
    const response = await fetch(`${ID}/token`, {
      method: 'POST',
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        scopes,
        device_code: device.device_code,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      }),
    });
    const body = await response.json();
    if (response.ok) {
      const account = await fetch(`${ID}/validate`, {
        headers: { Authorization: `OAuth ${body.access_token}` },
      });
      const { user_id: id, login } = await account.json();
      console.log(`✅ Connected ${login}`);
      return { id, login };
    }
    if (body.message !== 'authorization_pending') {
      throw new Error(`Twitch refused: ${body.message}`);
    }
  }
  throw new Error('The link expired');
}

async function main() {
  if (!callback?.startsWith('https://')) {
    throw new Error('Pass the https address of /twitch/events');
  }
  if (!credentials || !secret) {
    throw new Error(
      'TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET and TWITCH_EVENTSUB_SECRET must be set',
    );
  }

  const bot = await authorize(
    'the bot',
    'user:read:chat user:write:chat user:bot',
  );
  const channel = await authorize('the channel’s owner', 'channel:bot');

  const response = await fetch(`${HELIX}/eventsub/subscriptions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${await new TwitchAppToken().get(credentials)}`,
      'Client-Id': credentials.clientId,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      type: 'channel.chat.message',
      version: '1',
      condition: { broadcaster_user_id: channel.id, user_id: bot.id },
      transport: { method: 'webhook', callback, secret },
    }),
  });
  if (!response.ok) {
    const { message } = await response.json();
    throw new Error(`Twitch refused the subscription: ${message}`);
  }
  console.log(`\n✅ ${bot.login} now listens in ${channel.login}’s chat`);
}

main().catch((error) => {
  console.error(`❌ ${error.message}`);
  process.exit(1);
});
