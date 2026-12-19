/**
 * Stable entity IDs.
 *
 * Every entity in a project document has a prefixed random ID such as `scn_4k9z2m1q7x0b3c8d`.
 * IDs never change once created and never encode position: ordering lives in explicit ID arrays
 * (`sceneOrder`, `rootIds`, `children`), so reordering never renames anything.
 *
 * The prefix makes IDs self-describing in logs, AI tool calls and bug reports, and lets validation
 * reject an ID of the wrong kind (a node ID passed where a scene ID is expected).
 */

export const ID_PREFIX = {
  project: "prj",
  scene: "scn",
  node: "nod",
  character: "chr",
  asset: "ast",
  track: "trk",
  keyframe: "kfm",
  clip: "clp",
  bone: "bon",
  audioTrack: "aut",
  audioClip: "auc",
  scriptBlock: "scb",
  placement: "cpl",
} as const;

export type IdKind = keyof typeof ID_PREFIX;

const ID_BODY_LENGTH = 16;
const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

/** Matches any well-formed Toonix ID of the given kind. */
export function idPattern(kind: IdKind): RegExp {
  return new RegExp(`^${ID_PREFIX[kind]}_[0-9a-z]{8,32}$`);
}

interface CryptoLike {
  getRandomValues<T extends Uint8Array>(array: T): T;
}

function secureRandomBytes(count: number): Uint8Array {
  const cryptoImpl = (globalThis as unknown as { crypto?: CryptoLike }).crypto;
  if (!cryptoImpl) {
    throw new Error("Toonix needs Web Crypto (crypto.getRandomValues) to create IDs.");
  }
  return cryptoImpl.getRandomValues(new Uint8Array(count));
}

/** Creates IDs. Injected into the editor so tests can use deterministic sequences. */
export interface IdFactory {
  next(kind: IdKind): string;
}

/** Production ID factory: 16 base-36 characters (~82 bits) of cryptographic randomness. */
export const randomIds: IdFactory = {
  next(kind) {
    const bytes = secureRandomBytes(ID_BODY_LENGTH);
    let body = "";
    for (const byte of bytes) body += ALPHABET.charAt(byte % ALPHABET.length);
    return `${ID_PREFIX[kind]}_${body}`;
  },
};

/** Deterministic ID factory for tests and reproducible fixtures: `scn_00000001`, `scn_00000002`... */
export function sequentialIds(start = 0): IdFactory {
  let counter = start;
  return {
    next(kind) {
      counter += 1;
      return `${ID_PREFIX[kind]}_${counter.toString(36).padStart(8, "0")}`;
    },
  };
}
