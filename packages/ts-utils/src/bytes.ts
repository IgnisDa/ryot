export const bytesEqual = (left: Uint8Array, right: Uint8Array) =>
	left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);

export const concatBytes = (left: Uint8Array, right: Uint8Array) => {
	const joined = new Uint8Array(left.length + right.length);
	joined.set(left);
	joined.set(right, left.length);
	return joined;
};

const utf8 = new TextEncoder();

export const utf8ByteLength = (value: string) => utf8.encode(value).byteLength;
