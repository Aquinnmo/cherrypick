import { createRemoteJWKSet, decodeJwt, jwtVerify, type JWTVerifyGetKey } from "jose";

/** Returns the uid a Firebase ID token was issued to, and throws if the token is not valid. */
export type VerifyToken = (token: string) => Promise<string>;

const GOOGLE_KEYS =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

export function firebaseVerifier(
  projectId: string,
  keys: JWTVerifyGetKey = createRemoteJWKSet(new URL(GOOGLE_KEYS)),
): VerifyToken {
  return async (token) => {
    const { payload } = await jwtVerify(token, keys, {
      algorithms: ["RS256"],
      audience: projectId,
      issuer: `https://securetoken.google.com/${projectId}`,
      requiredClaims: ["sub", "exp"],
    });
    if (!payload.sub) throw new Error("The token has no uid.");
    return payload.sub;
  };
}

/** The Auth emulator does not sign its tokens. Only ever used together with the Firestore emulator. */
export const emulatorVerifier: VerifyToken = async (token) => {
  const { sub } = decodeJwt(token);
  if (!sub) throw new Error("The token has no uid.");
  return sub;
};
