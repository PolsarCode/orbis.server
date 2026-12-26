import { commands } from '../../src/bots/commands';

const API = 'https://discord.com/api/v10';

async function discord(path: string, init: RequestInit) {
  const response = await fetch(`${API}${path}`, init);
  if (!response.ok) {
    throw new Error(`Discord answered ${response.status} to ${path}`);
  }
  return response.json();
}

async function main() {
  const id = process.env.DISCORD_CLIENT_ID;
  const secret = process.env.DISCORD_CLIENT_SECRET;
  const { access_token: token } = await discord('/oauth2/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
    },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      scope: 'applications.commands.update',
    }),
  });

  for (const { name, description } of commands) {
    await discord(`/applications/${id}/commands`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name, description }),
    });
    console.log(`✅ Registered /${name}`);
  }
}

main().catch((error) => {
  console.error(`❌ ${error.message}`);
  process.exit(1);
});
