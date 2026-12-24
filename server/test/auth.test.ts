import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, UnsecuredJWT } from "jose";
import { beforeAll, expect, test } from "vitest";
import { firebaseVerifier, type VerifyToken } from "../src/auth";

const ISSUER = "https://securetoken.google.com/cherrypick-6";
let verify: VerifyToken;
let key: CryptoKey;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  key = pair.privateKey as CryptoKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: "k", alg: "RS256" };
  verify = firebaseVerifier("cherrypick-6", createLocalJWKSet({ keys: [jwk] }));
});

const sign = (claims: { iss?: string; aud?: string; exp?: string }, signingKey = key) =>
  new SignJWT()
    .setProtectedHeader({ alg: "RS256", kid: "k" })
    .setSubject("adam")
    .setIssuer(claims.iss ?? ISSUER)
    .setAudience(claims.aud ?? "cherrypick-6")
    .setIssuedAt()
    .setExpirationTime(claims.exp ?? "1h")
    .sign(signingKey);

test("accepts a valid token", async () => {
  expect(await verify(await sign({}))).toBe("adam");
});

test("rejects other projects, expired tokens, forged signatures and unsigned tokens", async () => {
  const forger = (await generateKeyPair("RS256")).privateKey as CryptoKey;
  const unsigned = new UnsecuredJWT().setSubject("adam").setIssuer(ISSUER)
    .setAudience("cherrypick-6").setIssuedAt().setExpirationTime("1h").encode();
  await expect(verify(await sign({ aud: "other" }))).rejects.toThrow();
  await expect(verify(await sign({ iss: "https://evil.example" }))).rejects.toThrow();
  await expect(verify(await sign({ exp: "-1m" }))).rejects.toThrow();
  await expect(verify(await sign({}, forger))).rejects.toThrow();
  await expect(verify(unsigned)).rejects.toThrow();
});
