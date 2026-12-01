// quick-261130-audiogen: Song Beat music analysis off the main thread — the pure analyser
// (songbeat-audio.ts) run inside a module Worker so a 5-minute song never janks the UI.
import { analyzeSamples } from './songbeat-audio';

self.onmessage = (e: MessageEvent<{ id: number; samples: Float32Array; rate: number }>) => {
	const { id, samples, rate } = e.data;
	try {
		self.postMessage({ id, features: analyzeSamples(samples, rate) });
	} catch (err) {
		self.postMessage({ id, error: String(err) });
	}
};
