const isFrameHeader = (marker: number) =>
	marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

const isStandalone = (marker: number) => marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8);

export const jpegDimensions = (bytes: Uint8Array) => {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (bytes.byteLength < 4 || view.getUint16(0) !== 0xffd8) {
		return null;
	}
	let offset = 2;
	while (offset + 4 <= bytes.byteLength) {
		if (view.getUint8(offset) !== 0xff) {
			return null;
		}
		const marker = view.getUint8(offset + 1);
		if (marker === 0xff || isStandalone(marker)) {
			offset += marker === 0xff ? 1 : 2;
			continue;
		}
		const length = view.getUint16(offset + 2);
		if (length < 2 || marker === 0xd9 || marker === 0xda) {
			return null;
		}
		if (isFrameHeader(marker)) {
			if (length < 7 || offset + 9 > bytes.byteLength) {
				return null;
			}
			const height = view.getUint16(offset + 5);
			const width = view.getUint16(offset + 7);
			return width > 0 && height > 0 ? { width, height } : null;
		}
		offset += 2 + length;
	}
	return null;
};
