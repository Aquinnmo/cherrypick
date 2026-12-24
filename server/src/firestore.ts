import { importPKCS8, SignJWT } from "jose";

// A small Firestore REST client. The Firebase Admin SDK needs Node APIs and more CPU
// than a Worker on the Free plan has.

export type Value = string | number | boolean | null | Value[] | { [key: string]: Value };
export type Fields = Record<string, Value>;

export interface Doc {
  id: string;
  fields: Fields;
  updateTime: string;
}

export interface Write {
  path: string;
  /** Omit to delete the document. */
  fields?: Fields;
  /** Field paths to change. Omit to replace the document. A path missing from `fields` is removed. */
  mask?: string[];
  /** Adds a value to an array field unless it is already there. */
  union?: { field: string; value: Value };
  precondition?: { exists: boolean } | { updateTime: string };
}

/** The write's precondition did not hold. */
export class ConflictError extends Error {}

interface RawDoc {
  name: string;
  fields?: Record<string, unknown>;
  updateTime: string;
}

export function encode(value: Value): Record<string, unknown> {
  if (value === null) return { nullValue: null };
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") {
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
  return { mapValue: { fields: encodeFields(value) } };
}

const encodeFields = (fields: Fields) =>
  Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, encode(value)]));

export function decode(raw: any): Value {
  if ("stringValue" in raw) return raw.stringValue;
  if ("integerValue" in raw) return Number(raw.integerValue);
  if ("doubleValue" in raw) return raw.doubleValue;
  if ("booleanValue" in raw) return raw.booleanValue;
  if ("arrayValue" in raw) return (raw.arrayValue.values ?? []).map(decode);
  if ("mapValue" in raw) return decodeFields(raw.mapValue.fields);
  return null;
}

const decodeFields = (fields: Record<string, unknown> = {}): Fields =>
  Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decode(value)]));

const toDoc = (raw: RawDoc): Doc => ({
  id: raw.name.slice(raw.name.lastIndexOf("/") + 1),
  fields: decodeFields(raw.fields),
  updateTime: raw.updateTime,
});

/** Joins field names into a path, quoting them because uids and game ids can start with a digit. */
export const fieldPath = (...names: string[]) =>
  names.map((name) => "`" + name.replace(/[\\`]/g, "\\$&") + "`").join(".");

export class Firestore {
  private readonly database: string;

  constructor(
    projectId: string,
    private readonly origin: string,
    private readonly token: () => Promise<string>,
  ) {
    this.database = `projects/${projectId}/databases/(default)`;
  }

  async getAll(paths: string[]): Promise<(Doc | null)[]> {
    if (paths.length === 0) return [];
    const names = paths.map((path) => this.name(path));
    const rows = await this.call<{ found?: RawDoc }[]>("documents:batchGet", {
      documents: [...new Set(names)],
    });
    const found = new Map(rows.flatMap(({ found }) => (found ? [[found.name, toDoc(found)]] : [])));
    return names.map((name) => found.get(name) ?? null);
  }

  async get(path: string): Promise<Doc | null> {
    return (await this.getAll([path]))[0] ?? null;
  }

  async whereArrayContains(collection: string, field: string, value: Value): Promise<Doc[]> {
    const rows = await this.call<{ document?: RawDoc }[]>("documents:runQuery", {
      structuredQuery: {
        from: [{ collectionId: collection }],
        where: {
          fieldFilter: { field: { fieldPath: field }, op: "ARRAY_CONTAINS", value: encode(value) },
        },
      },
    });
    return rows.flatMap(({ document }) => (document ? [toDoc(document)] : []));
  }

  /** Applies every write, or none of them. */
  async commit(...writes: Write[]): Promise<void> {
    await this.call("documents:commit", {
      writes: writes.map(({ path, fields, mask, union, precondition }) => ({
        ...(fields
          ? { update: { name: this.name(path), fields: encodeFields(fields) } }
          : { delete: this.name(path) }),
        ...(mask && { updateMask: { fieldPaths: mask } }),
        ...(union && {
          updateTransforms: [
            { fieldPath: union.field, appendMissingElements: { values: [encode(union.value)] } },
          ],
        }),
        ...(precondition && { currentDocument: precondition }),
      })),
    });
  }

  private name(path: string) {
    return `${this.database}/documents/${path}`;
  }

  private async call<T>(method: string, body: unknown): Promise<T> {
    const response = await fetch(`${this.origin}/v1/${this.database}/${method}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${await this.token()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (response.ok) return response.json();
    const text = await response.text();
    if (/"(ALREADY_EXISTS|FAILED_PRECONDITION|NOT_FOUND|ABORTED)"/.test(text)) {
      throw new ConflictError(text);
    }
    throw new Error(`Firestore ${method} failed with ${response.status}: ${text}`);
  }
}

/** Exchanges a service account key for access tokens, reusing each until shortly before it expires. */
export function serviceAccountToken(keyJson: string): () => Promise<string> {
  let cached: { token: string; expiresAt: number } | undefined;
  return async () => {
    if (cached && Date.now() < cached.expiresAt) return cached.token;
    const key = JSON.parse(keyJson) as { client_email: string; private_key: string };
    const audience = "https://oauth2.googleapis.com/token";
    const assertion = await new SignJWT({ scope: "https://www.googleapis.com/auth/datastore" })
      .setProtectedHeader({ alg: "RS256", typ: "JWT" })
      .setIssuer(key.client_email)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(await importPKCS8(key.private_key, "RS256"));
    const response = await fetch(audience, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
    });
    if (!response.ok) {
      throw new Error(`Google token exchange failed with ${response.status}: ${await response.text()}`);
    }
    const { access_token, expires_in } = (await response.json()) as {
      access_token: string;
      expires_in: number;
    };
    cached = { token: access_token, expiresAt: Date.now() + (expires_in - 300) * 1000 };
    return access_token;
  };
}
