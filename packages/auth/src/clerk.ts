import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { AuthError } from "./errors.js";

export interface VerifiedIdentity {
  provider: "clerk" | "dev";
  subject: string;
  claims: JWTPayload;
}

export interface ClerkVerifierConfig {
  issuer?: string;
  jwksUrl?: string;
  audience?: string | string[];
  allowDevFallback: boolean;
  devUserId: string;
  nodeEnv: string;
}

export async function verifyIdentity(token: string | null, config: ClerkVerifierConfig): Promise<VerifiedIdentity> {
  if ((token === null || token.length === 0) && config.allowDevFallback && config.nodeEnv !== "production") {
    return {
      provider: "dev",
      subject: config.devUserId,
      claims: { sub: config.devUserId }
    };
  }

  if (token === null || token.length === 0) {
    throw new AuthError("AUTH_INVALID", "Authentication is required.");
  }

  if (config.jwksUrl === undefined || config.issuer === undefined) {
    throw new AuthError("AUTH_CONFIG_MISSING", "Clerk verification is not configured.");
  }

  const jwks = createRemoteJWKSet(new URL(config.jwksUrl));
  const verifyOptions = config.audience === undefined
    ? { issuer: config.issuer }
    : { issuer: config.issuer, audience: config.audience };
  const result = await jwtVerify(token, jwks, verifyOptions);

  if (typeof result.payload.sub !== "string" || result.payload.sub.length === 0) {
    throw new AuthError("AUTH_INVALID", "The authentication token has no subject.");
  }

  return {
    provider: "clerk",
    subject: result.payload.sub,
    claims: result.payload
  };
}
