import { base64UrlToBytes, bytesToArrayBuffer, bytesToBase64Url, bytesToUtf8, utf8ToBytes } from "./encoding.js";

const algorithm = "AES-GCM";
const keyLengthBits = 256;
const ivLengthBytes = 12;

export interface EncryptedPayload {
  version: 1;
  algorithm: "AES-256-GCM";
  iv: string;
  ciphertext: string;
}

export async function encryptForUser(params: {
  masterSecret: string;
  userId: string;
  plaintext: string;
}): Promise<EncryptedPayload> {
  const key = await deriveUserKey(params.masterSecret, params.userId);
  const iv = new Uint8Array(ivLengthBytes);
  crypto.getRandomValues(iv);
  const ciphertext = await crypto.subtle.encrypt({ name: algorithm, iv }, key, bytesToArrayBuffer(utf8ToBytes(params.plaintext)));

  return {
    version: 1,
    algorithm: "AES-256-GCM",
    iv: bytesToBase64Url(iv),
    ciphertext: bytesToBase64Url(new Uint8Array(ciphertext))
  };
}

export async function decryptForUser(params: {
  masterSecret: string;
  userId: string;
  payload: EncryptedPayload;
}): Promise<string> {
  if (params.payload.version !== 1 || params.payload.algorithm !== "AES-256-GCM") {
    throw new Error("Unsupported encrypted payload format.");
  }

  const key = await deriveUserKey(params.masterSecret, params.userId);
  const plaintext = await crypto.subtle.decrypt(
    { name: algorithm, iv: bytesToArrayBuffer(base64UrlToBytes(params.payload.iv)) },
    key,
    bytesToArrayBuffer(base64UrlToBytes(params.payload.ciphertext))
  );

  return bytesToUtf8(new Uint8Array(plaintext));
}

export function serializeEncryptedPayload(payload: EncryptedPayload): string {
  return JSON.stringify(payload);
}

export function parseEncryptedPayload(value: string): EncryptedPayload {
  const parsed = JSON.parse(value) as Partial<EncryptedPayload>;

  if (parsed.version !== 1 || parsed.algorithm !== "AES-256-GCM" || typeof parsed.iv !== "string" || typeof parsed.ciphertext !== "string") {
    throw new Error("Invalid encrypted payload.");
  }

  return parsed as EncryptedPayload;
}

async function deriveUserKey(masterSecret: string, userId: string): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey("raw", bytesToArrayBuffer(utf8ToBytes(masterSecret)), "HKDF", false, ["deriveKey"]);

  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: bytesToArrayBuffer(utf8ToBytes(userId)),
      info: bytesToArrayBuffer(utf8ToBytes("smriti:user-data:v1"))
    },
    baseKey,
    { name: algorithm, length: keyLengthBits },
    false,
    ["encrypt", "decrypt"]
  );
}
