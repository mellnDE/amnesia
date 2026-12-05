import { LIVE_FRAME_EDGE, LIVE_FRAME_MAX_BYTES, LIVE_MAX_FRAMES } from '@vault/shared';

/**
 * The camera of the live mode: a preview, snapshots as JPEG (at most LIVE_FRAME_EDGE px) and, while it runs, the
 * last frames that showed something new (checked every 2 s on a tiny grey thumbnail). At the end of a turn the
 * current frame goes along with up to two earlier ones ("what I showed you while talking").
 */
export class Camera {
  readonly video: HTMLVideoElement;
  private stream: MediaStream | null = null;
  private canvas = document.createElement('canvas');
  private thumb = document.createElement('canvas');
  private lastThumb: Uint8ClampedArray | null = null;
  private history: string[] = [];
  private timer: number | null = null;
  facing: 'user' | 'environment' = 'user';

  constructor() {
    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.autoplay = true;
    this.thumb.width = 32;
    this.thumb.height = 24;
  }

  get on() {
    return !!this.stream;
  }

  async start(facing: 'user' | 'environment' = this.facing) {
    this.stop();
    this.facing = facing;
    this.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    this.video.srcObject = this.stream;
    await this.video.play().catch(() => {});
    this.history = [];
    this.lastThumb = null;
    this.timer = window.setInterval(() => this.watch(), 2000);
  }

  async flip() {
    await this.start(this.facing === 'user' ? 'environment' : 'user');
  }

  stop() {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  /** The current frame as a JPEG data URL (null without a picture yet). */
  snapshot(): string | null {
    const v = this.video;
    if (!this.stream || !v.videoWidth) return null;
    const scale = Math.min(1, LIVE_FRAME_EDGE / Math.max(v.videoWidth, v.videoHeight));
    this.canvas.width = Math.round(v.videoWidth * scale);
    this.canvas.height = Math.round(v.videoHeight * scale);
    const ctx = this.canvas.getContext('2d')!;
    // The front camera is shown mirrored, but the picture goes as the camera sees it (text stays readable).
    ctx.drawImage(v, 0, 0, this.canvas.width, this.canvas.height);
    for (const q of [0.72, 0.55, 0.4]) {
      const url = this.canvas.toDataURL('image/jpeg', q);
      if (url.length * 0.75 <= LIVE_FRAME_MAX_BYTES) return url;
    }
    return null;
  }

  /** Frames for the end of a turn: earlier ones that showed something new, then the current one. */
  frames(): string[] {
    const now = this.snapshot();
    const out = [...this.history, ...(now ? [now] : [])].slice(-LIVE_MAX_FRAMES);
    this.history = [];
    return out;
  }

  private watch() {
    const v = this.video;
    if (!v.videoWidth) return;
    const ctx = this.thumb.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(v, 0, 0, 32, 24);
    const px = ctx.getImageData(0, 0, 32, 24).data;
    const grey = new Uint8ClampedArray(32 * 24);
    for (let i = 0; i < grey.length; i++) grey[i] = (px[i * 4] * 3 + px[i * 4 + 1] * 6 + px[i * 4 + 2]) / 10;
    if (this.lastThumb) {
      let diff = 0;
      for (let i = 0; i < grey.length; i++) diff += Math.abs(grey[i] - this.lastThumb[i]);
      // A clear change of the scene (mean difference over 18 of 255): keep the frame.
      if (diff / grey.length > 18) {
        const shot = this.snapshot();
        if (shot) this.history = [...this.history, shot].slice(-(LIVE_MAX_FRAMES - 1));
      }
    }
    this.lastThumb = grey;
  }
}
