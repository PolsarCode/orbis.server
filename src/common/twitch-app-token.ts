import {
  OAUTH_TIMEOUT_MS,
  oauthProviders,
} from '../auth/oauth/oauth-providers';

export type TwitchCredentials = { clientId: string; clientSecret: string };

export function twitchCredentials(): TwitchCredentials | null {
  const clientId = oauthProviders.twitch.clientId();
  const clientSecret = oauthProviders.twitch.clientSecret();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export class TwitchAppToken {
  private saved: { value: string; expiresAt: number } | null = null;

  clear() {
    this.saved = null;
  }

  async get({ clientId, clientSecret }: TwitchCredentials) {
    if (this.saved && this.saved.expiresAt > Date.now()) {
      return this.saved.value;
    }

    const response = await fetch(oauthProviders.twitch.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'client_credentials',
      }),
      signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
    });
    if (!response.ok)
      throw new Error(`Token request failed with ${response.status}`);

    const { access_token: value, expires_in: expiresIn } =
      (await response.json()) as { access_token: string; expires_in: number };
    this.saved = {
      value,
      expiresAt: Date.now() + Math.max(expiresIn - 300, 60) * 1000,
    };
    return value;
  }
}
