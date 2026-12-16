// Thin client for Habitica API v3. Credentials come only from env vars.
const BASE = "https://habitica.com/api/v3";

export class HabiticaError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

export type FetchLike = typeof fetch;

export class Habitica {
  constructor(
    private userId: string,
    private apiToken: string,
    private fetchImpl: FetchLike = fetch,
  ) {}

  static fromEnv(fetchImpl?: FetchLike): Habitica {
    const userId = process.env.HABITICA_USER_ID;
    const token = process.env.HABITICA_API_TOKEN;
    if (!userId || !token) {
      throw new HabiticaError(
        "Server is missing HABITICA_USER_ID or HABITICA_API_TOKEN. Add them in Vercel > Project > Settings > Environment Variables, then redeploy.",
        500,
      );
    }
    return new Habitica(userId, token, fetchImpl);
  }

  async request<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetchImpl(BASE + path, {
      method,
      headers: {
        "x-api-user": this.userId,
        "x-api-key": this.apiToken,
        // Habitica asks third-party tools to identify as "<authorUserId>-<AppName>"
        "x-client": `${this.userId}-ClaudeMCPConnector`,
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    let json: any = null;
    try {
      json = await res.json();
    } catch {
      /* non-JSON body */
    }

    if (res.status === 429) {
      const reset = res.headers.get("x-ratelimit-reset");
      throw new HabiticaError(
        `Habitica rate limit hit (about 30 requests/min). Try again after ${reset ?? "a minute"}.`,
        429,
      );
    }
    if (!res.ok || (json && json.success === false)) {
      const msg = json?.message || json?.error || res.statusText || "Unknown Habitica error";
      throw new HabiticaError(`Habitica ${res.status}: ${msg}`, res.status);
    }
    return (json?.data ?? json) as T;
  }
}
