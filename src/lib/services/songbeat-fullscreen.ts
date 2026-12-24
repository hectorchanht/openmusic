// quick-261223-fullscreen (Hector 2026-12-23: "The game thing can be select
// to show game field in full screen so the game is real real game" / "We are
// talking about osu experience in web music player baby"): two-layer
// fullscreen for Song Beat.
//
// Layer 1 (always works): in-app immersive — the SAME .game root expands via
// CSS to fixed inset-0 above Now Playing chrome. No DOM move, no remount, so
// score/combo/chart/judgment are untouched across enter/exit.
// Layer 2 (where supported): the real Fullscreen API on that container
// (desktop/Android Chrome, iPad Safari). iPhone Safari has no element
// fullscreen — requestFullscreen is simply absent/rejecting there, and the
// immersive layer carries the experience. Never an error, never a dead
// button.
//
// State sync: if the browser leaves native fullscreen on its own (Esc, OS
// gesture), fullscreenchange drops immersive too — UI never desyncs from
// reality. Esc in immersive-only mode exits via the key handler.
// Fullscreen is momentary: never persisted, never auto-entered on load.

export interface FullscreenDoc {
	fullscreenElement: unknown;
	exitFullscreen?: () => Promise<void> | void;
	addEventListener(type: string, fn: () => void): void;
	removeEventListener(type: string, fn: () => void): void;
}

export interface FullscreenEl {
	requestFullscreen?: () => Promise<void> | void;
}

export interface FullscreenState {
	immersive: boolean;
	native: boolean;
}

export class SongBeatFullscreen {
	state: FullscreenState = { immersive: false, native: false };
	private onChange: (s: FullscreenState) => void;
	private doc: FullscreenDoc | null;
	private el: () => FullscreenEl | null | undefined;
	private disposed = false;

	constructor(opts: {
		doc: FullscreenDoc | null;
		el: () => FullscreenEl | null | undefined;
		onChange: (s: FullscreenState) => void;
	}) {
		this.doc = opts.doc;
		this.el = opts.el;
		this.onChange = opts.onChange;
		this.doc?.addEventListener('fullscreenchange', this.handleNativeChange);
	}

	private emit(): void {
		this.onChange({ ...this.state });
	}

	private handleNativeChange = (): void => {
		if (this.disposed) return;
		const nativeNow = !!this.doc && this.doc.fullscreenElement != null;
		if (nativeNow) {
			if (!this.state.native) {
				this.state = { immersive: true, native: true };
				this.emit();
			}
		} else if (this.state.native) {
			// Browser/OS left native fullscreen (Esc etc.) — exit fully so the
			// toggle icon and layout match reality.
			this.state = { immersive: false, native: false };
			this.emit();
		}
	};

	async enter(): Promise<void> {
		if (this.state.immersive) return;
		// Immersive first: the field is fullscreen even if the native request
		// is missing or refused.
		this.state = { immersive: true, native: false };
		this.emit();
		try {
			const el = this.el();
			if (el?.requestFullscreen) {
				await el.requestFullscreen();
				if (!this.disposed && this.state.immersive) {
					this.state = { immersive: true, native: true };
					this.emit();
				}
			}
		} catch {
			/* refused (iframe policy / iPhone Safari / native shell) — immersive stays */
		}
	}

	async exit(): Promise<void> {
		if (!this.state.immersive && !this.state.native) return;
		const wasNative = this.state.native;
		this.state = { immersive: false, native: false };
		this.emit();
		if (wasNative) {
			try {
				await this.doc?.exitFullscreen?.();
			} catch {
				/* already out */
			}
		}
	}

	async toggle(): Promise<void> {
		if (this.state.immersive) await this.exit();
		else await this.enter();
	}

	/** Esc exits immersive-only mode; native mode's Esc is the browser's. */
	handleKey(key: string): boolean {
		if (key === 'Escape' && this.state.immersive && !this.state.native) {
			void this.exit();
			return true;
		}
		return false;
	}

	dispose(): void {
		this.disposed = true;
		this.doc?.removeEventListener('fullscreenchange', this.handleNativeChange);
		if (this.state.native) {
			try {
				void this.doc?.exitFullscreen?.();
			} catch {
				/* already out */
			}
		}
		this.state = { immersive: false, native: false };
	}
}
