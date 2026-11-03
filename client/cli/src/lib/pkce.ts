import { createHash, randomBytes } from "node:crypto";

export interface PkceMaterial {
  state: string;
  codeVerifier: string;
  challenge: string;
}

export function generatePkce(): PkceMaterial {
  const state = randomBytes(32).toString("base64url");
  const codeVerifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return { state, codeVerifier, challenge };
}
