// Encrypted daemon connection, WebSocket subprotocol omw.v2. The handshake
// and frame format are described in internal/bridge/channel.go; this file is
// the extension side, with WebCrypto. The daemon checks the static key that
// the handshake names against the keys enrolled at pairing, and the token
// salts the key derivation, so the token itself never crosses the socket.
export const channelSubprotocol = "omw.v2";
export const channelVersion = 1;
const label = "omw-channel-1";
const toDaemon = 1;
const toExtension = 2;
const maxFrames = 2 ** 32;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

// The extension's static key pair and the daemon's static public key, saved
// with the token in chrome.storage.local.
export type ChannelKeys = { privateKey: JsonWebKey; publicKey: string; daemonKey: string };

// Seals and opens the frames of one connection. seal numbers frames in call
// order and open accepts them only in sequence; callers send and handle the
// results in the same order.
export type Sealer = {
  seal: (plain: string) => Promise<Uint8Array<ArrayBuffer>>;
  open: (frame: ArrayBuffer) => Promise<string>;
};

export function encode64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

export function decode64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

// An X25519 public key: 32 bytes, base64url without padding.
export const validKey = (key: unknown): key is string =>
  typeof key === "string" && /^[\w-]{43}$/u.test(key);

export const validChannel = (value: unknown): value is ChannelKeys => {
  const keys = value as Partial<ChannelKeys> | undefined;
  return (
    typeof keys?.privateKey === "object" &&
    keys.privateKey !== null &&
    validKey(keys.publicKey) &&
    validKey(keys.daemonKey)
  );
};

export async function generateChannelKey(): Promise<Omit<ChannelKeys, "daemonKey">> {
  const pair = (await crypto.subtle.generateKey({ name: "X25519" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return {
    privateKey: await crypto.subtle.exportKey("jwk", pair.privateKey),
    publicKey: encode64(raw),
  };
}

// The first 16 bytes of the SHA-256 of a public key in groups of four hex
// digits, as omw connection prints them.
export async function fingerprint(key: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", decode64(key)));
  const hex = Array.from(digest.subarray(0, 16), (byte) => byte.toString(16).padStart(2, "0"));
  return Array.from({ length: 8 }, (_, i) => hex.slice(2 * i, 2 * i + 2).join("")).join(" ");
}

type Handshake = {
  type: "handshake";
  version: number;
  key: string;
  static?: string;
  nonce: string;
  enroll?: boolean;
  reason?: string;
};

const x25519 = { name: "X25519" } as const;
const importPublic = (key: string) =>
  crypto.subtle.importKey("raw", decode64(key), x25519, false, []);
const agree = async (privateKey: CryptoKey, publicKey: CryptoKey) =>
  new Uint8Array(
    await crypto.subtle.deriveBits({ name: "X25519", public: publicKey }, privateKey, 256),
  );

function sequenced(dir: number, seq: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(12);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, dir);
  view.setUint32(4, Math.floor(seq / 2 ** 32));
  view.setUint32(8, seq >>> 0);
  return bytes;
}

function sealer(send: CryptoKey, recv: CryptoKey): Sealer {
  let sendSeq = 0;
  let recvSeq = 0;
  const additionalData = encoder.encode(label);
  return {
    async seal(plain) {
      if (sendSeq >= maxFrames) throw new Error("the connection sealed its last frame");
      const nonce = sequenced(toDaemon, sendSeq++);
      const sealed = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: nonce, additionalData },
        send,
        encoder.encode(plain),
      );
      const frame = new Uint8Array(8 + sealed.byteLength);
      frame.set(nonce.subarray(4));
      frame.set(new Uint8Array(sealed), 8);
      return frame;
    },
    async open(frame) {
      if (frame.byteLength < 24) throw new Error("short frame");
      const view = new DataView(frame);
      const seq = view.getUint32(0) * 2 ** 32 + view.getUint32(4);
      if (seq !== recvSeq) throw new Error(`frame ${seq} out of sequence; expected ${recvSeq}`);
      const nonce = sequenced(toExtension, recvSeq++);
      let plain: ArrayBuffer;
      try {
        plain = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: nonce, additionalData },
          recv,
          frame.slice(8),
        );
      } catch {
        throw new Error("frame authentication failed");
      }
      return decoder.decode(plain);
    },
  };
}

// Starts a handshake: message is the first frame to send, and finish turns
// the daemon's reply into the connection's sealer. A daemon that refuses the
// handshake replies with a reason, which finish throws. Keys without a daemon
// key enroll the extension key: the daemon sends its key in the reply and
// records the extension key once the sealed hello proves the token.
export async function startHandshake(
  keys: Omit<ChannelKeys, "daemonKey"> & { daemonKey?: string },
): Promise<{
  message: string;
  finish: (
    reply: string,
    token: string,
    browser: string,
  ) => Promise<{ sealer: Sealer; daemonKey: string }>;
}> {
  const ephemeral = (await crypto.subtle.generateKey(x25519, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const client: Handshake = {
    type: "handshake",
    version: channelVersion,
    key: encode64(new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey))),
    static: keys.publicKey,
    nonce: encode64(crypto.getRandomValues(new Uint8Array(16))),
    ...(keys.daemonKey ? {} : { enroll: true }),
  };
  return {
    message: JSON.stringify(client),
    async finish(reply, token, browser) {
      const server = JSON.parse(reply) as Partial<Handshake>;
      if (server.type !== "handshake") throw new Error("the daemon did not answer the handshake");
      if (server.reason) throw new Error(server.reason);
      const daemonKey = keys.daemonKey ?? server.static;
      if (
        server.version !== channelVersion ||
        !validKey(server.key) ||
        !validKey(daemonKey) ||
        !server.nonce
      )
        throw new Error("invalid daemon handshake");
      const staticKey = await crypto.subtle.importKey("jwk", keys.privateKey, x25519, false, [
        "deriveBits",
      ]);
      const [serverEphemeral, serverStatic] = await Promise.all([
        importPublic(server.key),
        importPublic(daemonKey),
      ]);
      const ikm = new Uint8Array(128);
      const results = await Promise.all([
        agree(ephemeral.privateKey, serverEphemeral),
        agree(ephemeral.privateKey, serverStatic),
        agree(staticKey, serverEphemeral),
        agree(staticKey, serverStatic),
      ]);
      results.forEach((result, i) => ikm.set(result, 32 * i));
      const parts = [
        label,
        browser,
        client.key,
        keys.publicKey,
        client.nonce,
        server.key,
        server.nonce,
        daemonKey,
      ].map((part) => encoder.encode(part));
      const transcript = new Uint8Array(parts.reduce((size, part) => size + 4 + part.length, 0));
      let at = 0;
      for (const part of parts) {
        new DataView(transcript.buffer).setUint32(at, part.length);
        transcript.set(part, at + 4);
        at += 4 + part.length;
      }
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", transcript));
      const info = `${label} keys ${Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("")}`;
      const material = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
      const okm = new Uint8Array(
        await crypto.subtle.deriveBits(
          {
            name: "HKDF",
            hash: "SHA-256",
            salt: encoder.encode(token),
            info: encoder.encode(info),
          },
          material,
          512,
        ),
      );
      const aes = (bytes: Uint8Array<ArrayBuffer>, usage: KeyUsage) =>
        crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [usage]);
      return {
        sealer: sealer(await aes(okm.slice(0, 32), "encrypt"), await aes(okm.slice(32), "decrypt")),
        daemonKey,
      };
    },
  };
}

export type PairDiscovery = {
  protocol: "pair.v1";
  sid: string;
  daemon_eph: string;
  daemon_static: string;
  expires_in_seconds: number;
};

export type PairV1Client = {
  staticKeys: Omit<ChannelKeys, "daemonKey">;
  ephPublic: string;
  sas: string;
  proveClaim: () => Promise<string>;
  openBundle: (nonceB64: string, cipherB64: string) => Promise<{ token: string; key: string }>;
};

// Computes the Pair v1 X25519 agreement (ee || es || se), origin-bound transcript
// digest, 6-digit SAS verification code, HMAC claim proof, and AES-GCM unwrapper.
export async function startPairV1(
  discovery: PairDiscovery,
  origin: string,
  browser: "chrome" | "firefox",
): Promise<PairV1Client> {
  if (!validKey(discovery.daemon_eph) || !validKey(discovery.daemon_static)) {
    throw new Error("invalid daemon Pair v1 keys");
  }
  const [ephemeral, staticKeys] = await Promise.all([
    crypto.subtle.generateKey(x25519, true, ["deriveBits"]) as Promise<CryptoKeyPair>,
    generateChannelKey(),
  ]);
  const ephPublic = encode64(
    new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey)),
  );
  const staticPrivate = await crypto.subtle.importKey("jwk", staticKeys.privateKey, x25519, false, [
    "deriveBits",
  ]);
  const [daemonEph, daemonStatic] = await Promise.all([
    importPublic(discovery.daemon_eph),
    importPublic(discovery.daemon_static),
  ]);

  const ikm = new Uint8Array(96);
  const agreed = await Promise.all([
    agree(ephemeral.privateKey, daemonEph),
    agree(ephemeral.privateKey, daemonStatic),
    agree(staticPrivate, daemonEph),
  ]);
  agreed.forEach((part, i) => ikm.set(part, 32 * i));

  const fields = [
    discovery.protocol,
    discovery.sid,
    origin,
    browser,
    discovery.daemon_eph,
    discovery.daemon_static,
    ephPublic,
    staticKeys.publicKey,
  ].map((part) => encoder.encode(part));
  const transcriptBytes = new Uint8Array(fields.reduce((acc, part) => acc + 4 + part.length, 0));
  let offset = 0;
  for (const part of fields) {
    new DataView(transcriptBytes.buffer).setUint32(offset, part.length);
    transcriptBytes.set(part, offset + 4);
    offset += 4 + part.length;
  }
  const transcript = new Uint8Array(await crypto.subtle.digest("SHA-256", transcriptBytes));
  const hexDigest = Array.from(transcript, (b) => b.toString(16).padStart(2, "0")).join("");
  const material = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const okm = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: encoder.encode(discovery.sid),
        info: encoder.encode(`${discovery.protocol} keys ${hexDigest}`),
      },
      material,
      768,
    ),
  );
  const sasNum = new DataView(okm.buffer).getUint32(0) % 1_000_000;
  const sasDigits = String(sasNum).padStart(6, "0");
  const sas = `${sasDigits.slice(0, 3)} ${sasDigits.slice(3)}`;
  const claimKey = await crypto.subtle.importKey(
    "raw",
    okm.slice(32, 64),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const wrapKey = await crypto.subtle.importKey("raw", okm.slice(64, 96), "AES-GCM", false, [
    "decrypt",
  ]);
  const claimMsg = new Uint8Array(5 + transcript.byteLength);
  claimMsg.set(encoder.encode("claim"), 0);
  claimMsg.set(transcript, 5);

  return {
    staticKeys,
    ephPublic,
    sas,
    async proveClaim() {
      const sig = await crypto.subtle.sign("HMAC", claimKey, claimMsg);
      return encode64(new Uint8Array(sig));
    },
    async openBundle(nonceB64, cipherB64) {
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: decode64(nonceB64), additionalData: transcript },
        wrapKey,
        decode64(cipherB64),
      );
      return JSON.parse(decoder.decode(plain)) as { token: string; key: string };
    },
  };
}
