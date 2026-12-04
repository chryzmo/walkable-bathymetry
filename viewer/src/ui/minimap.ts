import type { Manifest } from '../bundle/types';

const SIZE_CSS_PX = 180;

/**
 * Where world point (x, z) falls on the preview image, as fractions 0..1 from
 * its west (u) and north (v) edges.  The preview covers the whole grid, so
 * its outer edges are ``±size_px * meters_per_pixel / 2`` from the origin.
 */
export function minimapPosition(
  manifest: Manifest,
  x: number,
  z: number,
): { u: number; v: number } {
  const width = manifest.size_px * manifest.meters_per_pixel;
  return { u: x / width + 0.5, v: z / width + 0.5 };
}

/**
 * Heading on the map, in radians clockwise from north (up).  The camera faces
 * north (-z) at yaw 0, and positive yaw turns left.
 */
export function minimapHeading(yaw: number): number {
  return -yaw;
}

/** The preview image with a marker for the player's position and heading. */
export class Minimap {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly scale: number;

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly image: HTMLImageElement,
    private readonly manifest: Manifest,
  ) {
    this.scale = Math.min(window.devicePixelRatio, 2);
    canvas.width = SIZE_CSS_PX * this.scale;
    canvas.height = SIZE_CSS_PX * this.scale;
    canvas.style.width = `${SIZE_CSS_PX}px`;
    canvas.style.height = `${SIZE_CSS_PX}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas not available');
    this.ctx = ctx;
  }

  /** A minimap for the arena, or null (and the canvas hidden) without a preview. */
  static async create(
    canvas: HTMLCanvasElement,
    manifest: Manifest,
    previewUrl: string | undefined,
  ): Promise<Minimap | null> {
    canvas.hidden = true;
    if (previewUrl === undefined) return null;
    const image = new Image();
    image.src = previewUrl;
    try {
      await image.decode();
    } catch {
      console.warn(`minimap: could not load ${previewUrl}`);
      return null;
    }
    canvas.hidden = false;
    return new Minimap(canvas, image, manifest);
  }

  update(x: number, z: number, yaw: number): void {
    const { ctx, canvas } = this;
    const w = canvas.width;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.image, 0, 0, w, w);
    const { u, v } = minimapPosition(this.manifest, x, z);
    ctx.save();
    ctx.translate(u * w, v * w);
    ctx.rotate(minimapHeading(yaw));
    const s = 7 * this.scale;
    ctx.beginPath();
    ctx.moveTo(0, -s * 1.4);
    ctx.lineTo(s * 0.8, s);
    ctx.lineTo(0, s * 0.45);
    ctx.lineTo(-s * 0.8, s);
    ctx.closePath();
    ctx.fillStyle = '#ff5a36';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5 * this.scale;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}
