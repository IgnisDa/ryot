import { compareCodeUnits } from "./order";

type HashInput = string | Uint8Array;
type HashAlgorithm = "sha1" | "sha256";
type BunCrypto = {
	CryptoHasher: new (algorithm: HashAlgorithm, secret?: HashInput) => CryptoHasher;
};
type CryptoHasher = {
	digest(): Uint8Array;
	update(value: HashInput): CryptoHasher;
	digest(format: "hex" | "base64url"): string;
};

const bun = (globalThis as typeof globalThis & { Bun: BunCrypto }).Bun;

const createHasher = (algorithm: HashAlgorithm, secret?: HashInput) =>
	secret === undefined ? new bun.CryptoHasher(algorithm) : new bun.CryptoHasher(algorithm, secret);

export const createSha256Hasher = () => createHasher("sha256");

export const sha256Hex = (value: HashInput) => createSha256Hasher().update(value).digest("hex");

export const sha256Base64Url = (value: HashInput) =>
	createSha256Hasher().update(value).digest("base64url");

export const hmacDigest = (algorithm: HashAlgorithm, secret: HashInput, value: HashInput) =>
	Uint8Array.from(createHasher(algorithm, secret).update(value).digest());

export const hmacSha256Base64Url = (secret: HashInput, value: HashInput) =>
	createHasher("sha256", secret).update(value).digest("base64url");

export const canonicalByteFileSetHash = (
	files: Iterable<{ readonly path: string; readonly contents: Uint8Array }>,
) => {
	const hasher = createSha256Hasher();
	for (const { path, contents } of [...files].sort(({ path: left }, { path: right }) =>
		compareCodeUnits(left, right),
	)) {
		hasher.update(`${path.length}:${path}:${contents.byteLength}:`);
		hasher.update(contents);
	}
	return hasher.digest("hex");
};

export const canonicalFileSetHash = (
	files: Iterable<{ readonly path: string; readonly contents: string }>,
) => {
	const encoder = new TextEncoder();
	return canonicalByteFileSetHash(
		Array.from(files, ({ path, contents }) => ({ path, contents: encoder.encode(contents) })),
	);
};

export const canonicalFileRecordHash = (files: Readonly<Record<string, string>>) =>
	canonicalFileSetHash(Object.entries(files).map(([path, contents]) => ({ path, contents })));
