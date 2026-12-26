import { twitchCredentials } from '../../src/common/twitch-app-token';

const ID = 'https://id.twitch.tv/oauth2';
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
  if (!credentials) {
    throw new Error('TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET must be set');
  }

  const bot = await authorize(
    'the bot',
    'user:read:chat user:write:chat user:bot user:read:moderated_channels',
  );
  console.log(`\n👉 Set TWITCH_BOT_USER_ID to ${bot.id}`);
}

main().catch((error) => {
  console.error(`❌ ${error.message}`);
  process.exit(1);
});
