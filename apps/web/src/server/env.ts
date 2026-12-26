import { env as workerEnv } from "cloudflare:workers";

export interface Env {
  HYPERDRIVE: Hyperdrive;
  TUNNEL_DO: DurableObjectNamespace;
  LINK_START_RATE_LIMITER: RateLimit;
  BASE_DOMAIN: string;
  APP_URL: string;
  CONNECT_SERVER_URL_TEMPLATE?: string;
  DEV_EMAIL_PASSWORD_AUTH?: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  BETTER_AUTH_SECRET: string;
  LANDING_POSTHOG_KEY?: string;
  RESEND_API_KEY?: string;
  RESEND_AUDIENCE_ID?: string;
  MODEL_CATALOG?: R2Bucket;
  MARKETPLACE?: R2Bucket;
  ASSETLINKS_SHA256_FINGERPRINTS?: string;
  PRESENCE_WRITES?: string;
}

export function getEnv(): Env {
  return workerEnv as unknown as Env;
}
