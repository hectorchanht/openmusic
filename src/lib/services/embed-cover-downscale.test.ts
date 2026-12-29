// The browser half of embed-cover, with a fake decoder and canvas: a big embedded cover becomes a
// small JPEG for the rows, and any failure gives null so the rows keep their gradient. (The size math
// and the no-canvas case are in embed-cover.test.ts.)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { downscaleCoverImage } from './embed-cover';

const PNG = 'data:image/png;base64,AAECAw==';
const decoded = { width: 800, height: 400, close: vi.fn() };
const drawImage = vi.fn();
let made: { w: number; h: number }[] = [];
let encode: () => Promise<Blob>;
const encodeOpts = vi.fn();

class FakeCanvas {
	constructor(w: number, h: number) {
		made.push({ w, h });
	}
	getContext(): unknown {
		return { drawImage };
	}
	convertToBlob(o: unknown) {
		encodeOpts(o);
		return encode();
	}
}

beforeEach(() => {
	vi.clearAllMocks();
	made = [];
	encode = async () => new Blob([new Uint8Array([1, 2, 3])]);
	vi.stubGlobal('createImageBitmap', vi.fn(async () => decoded));
	vi.stubGlobal('OffscreenCanvas', FakeCanvas);
});
afterEach(() => vi.unstubAllGlobals());

describe('downscaleCoverImage', () => {
	it('draws the cover into the bounded box and returns it as a JPEG data url', async () => {
		expect(await downscaleCoverImage(PNG)).toBe('data:image/jpeg;base64,AQID');
		expect(made).toEqual([{ w: 192, h: 96 }]);
		expect(drawImage).toHaveBeenCalledWith(decoded, 0, 0, 192, 96);
		expect(encodeOpts).toHaveBeenCalledWith({ type: 'image/jpeg', quality: 0.7 });
		expect(decoded.close).toHaveBeenCalled();
	});

	it('honours the size it is asked for', async () => {
		await downscaleCoverImage(PNG, 50);
		expect(made).toEqual([{ w: 50, h: 25 }]);
	});

	it.each<[string, () => void]>([
		['bytes that do not decode', () => vi.stubGlobal('createImageBitmap', async () => Promise.reject(new Error('decode')))],
		['an image with no size', () => vi.stubGlobal('createImageBitmap', async () => ({ width: 0, height: 0 }))],
		['no 2d context', () => vi.stubGlobal('OffscreenCanvas', class extends FakeCanvas { getContext() { return null; } })],
		['an encoder that fails', () => (encode = () => Promise.reject(new Error('encode')))],
		['an encoder that returns nothing', () => (encode = async () => new Blob([]))]
	])('%s gives null, never a throw', async (_name, breakIt) => {
		breakIt();
		expect(await downscaleCoverImage(PNG)).toBeNull();
	});

	it('falls back to <img> and <canvas> where the worker APIs are missing', async () => {
		vi.stubGlobal('createImageBitmap', undefined);
		vi.stubGlobal('OffscreenCanvas', undefined);
		const revoke = vi.spyOn(URL, 'revokeObjectURL');
		vi.stubGlobal('Image', class {
			naturalWidth = 100;
			naturalHeight = 400;
			onload = () => {};
			set src(_u: string) {
				queueMicrotask(() => this.onload());
			}
		});
		const canvas = {
			width: 0,
			height: 0,
			getContext: () => ({ drawImage }),
			toBlob: (cb: (b: Blob) => void) => cb(new Blob([new Uint8Array([9])]))
		};
		vi.stubGlobal('document', { createElement: () => canvas });
		expect(await downscaleCoverImage(PNG)).toBe('data:image/jpeg;base64,CQ==');
		expect([canvas.width, canvas.height]).toEqual([48, 192]);
		expect(revoke).toHaveBeenCalledTimes(1);
	});
});
