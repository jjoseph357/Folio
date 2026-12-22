import { pictureInWorker } from '../engine/pageDrawPool';

/**
 * Pictures of music (photos, scans, screenshots) made into a PDF score, one page each.
 *
 * A JPEG or a plain PNG goes in exactly as it is: nothing is unpacked, so it takes no time, no
 * quality is lost and the score is no bigger than the picture. (Unpacked and squeezed again, as
 * this once did, a 3.6 MB photo became a 37 MB score and froze the app for three seconds.)
 * Others (WebP, HEIC, see-through or very large pictures) are redrawn as a JPEG on white.
 */

/** Pictures bigger than this are shrunk: about 350 dots per inch on a letter page, sharp when
    zoomed in, and within what an iPad can draw at once. */
const MAX_PIXELS = 12_600_000;
/** US Letter, in points. The height follows the picture. */
const PAGE_WIDTH = 612;

interface PagePicture {
  width: number;
  height: number;
  /** Which way up it was taken (Exif, 1–8). */
  orientation: number;
  /** The image's PDF entries after its size, and its data. */
  entries: string;
  data: Uint8Array;
}

export async function imagesToPdf(images: ReadonlyArray<Blob | Uint8Array>): Promise<Uint8Array> {
  if (images.length === 0) throw new Error('There are no pictures to add.');
  const pdf = new PdfWriter();
  // One at a time, so a long set of photos never needs them all in memory unpacked.
  for (const image of images) {
    const bytes = image instanceof Uint8Array ? image : new Uint8Array(await image.arrayBuffer());
    pdf.addPage(asIs(bytes) ?? (await redrawn(bytes)));
  }
  return pdf.finish();
}

const asIs = (bytes: Uint8Array): PagePicture | null => {
  const picture = readJpeg(bytes) ?? readPng(bytes);
  return picture && picture.width * picture.height <= MAX_PIXELS ? picture : null;
};

const u16 = (b: Uint8Array, at: number) => (b[at] << 8) | b[at + 1];
const u32 = (b: Uint8Array, at: number) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;

/** A grey or colour JPEG. Null for anything else, and for kinds a PDF can't hold as they are. */
function readJpeg(b: Uint8Array): PagePicture | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let orientation = 1;
  let at = 2;
  while (at + 9 < b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1];
    if (marker === 0xff) {
      at++;
      continue;
    }
    const length = u16(b, at + 2);
    // SOF0–2: the ordinary and progressive kinds.
    if (marker >= 0xc0 && marker <= 0xc2) {
      const bits = b[at + 4];
      const parts = b[at + 9];
      const [height, width] = [u16(b, at + 5), u16(b, at + 7)];
      if (bits !== 8 || (parts !== 1 && parts !== 3) || width === 0 || height === 0) return null;
      const space = parts === 1 ? '/DeviceGray' : '/DeviceRGB';
      return {
        width,
        height,
        orientation,
        entries: `/ColorSpace ${space} /BitsPerComponent 8 /Filter /DCTDecode`,
        data: b,
      };
    }
    if (marker === 0xda || marker === 0xd9 || (marker > 0xc2 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)) return null;
    if (marker === 0xe1) orientation = exifOrientation(b.subarray(at + 4, at + 2 + length)) ?? orientation;
    at += 2 + length;
  }
  return null;
}

function exifOrientation(b: Uint8Array): number | null {
  // "Exif\0\0", then a TIFF header saying which end numbers start from.
  if (b.length < 14 || b[0] !== 0x45 || b[1] !== 0x78 || b[2] !== 0x69 || b[3] !== 0x66) return null;
  const view = new DataView(b.buffer, b.byteOffset + 6, b.byteLength - 6);
  const little = view.getUint16(0) === 0x4949;
  const ifd = view.getUint32(4, little);
  if (ifd + 2 > view.byteLength) return null;
  const count = view.getUint16(ifd, little);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > view.byteLength) return null;
    if (view.getUint16(entry, little) !== 0x0112) continue;
    const value = view.getUint16(entry + 8, little);
    return value >= 1 && value <= 8 ? value : null;
  }
  return null;
}

/** A PNG with no transparency and drawn top to bottom: its data is already what a PDF holds. */
function readPng(b: Uint8Array): PagePicture | null {
  if (b.length < 45 || u32(b, 0) !== 0x89504e47 || u32(b, 4) !== 0x0d0a1a0a) return null;
  const [width, height] = [u32(b, 16), u32(b, 20)];
  const [bits, colour, interlaced] = [b[24], b[25], b[28]];
  if (bits > 8 || interlaced !== 0 || ![0, 2, 3].includes(colour) || width === 0 || height === 0) return null;
  const parts: Uint8Array[] = [];
  let palette = '';
  for (let at = 8; at + 12 <= b.length; ) {
    const length = u32(b, at);
    const type = u32(b, at + 4);
    const body = b.subarray(at + 8, at + 8 + length);
    if (body.length < length) return null;
    if (type === 0x49444154) parts.push(body); // IDAT
    else if (type === 0x74524e53) return null; // tRNS: see-through
    else if (type === 0x504c5445) palette = [...body].map((v) => v.toString(16).padStart(2, '0')).join(''); // PLTE
    else if (type === 0x49454e44) break; // IEND
    at += 12 + length;
  }
  if (parts.length === 0 || (colour === 3 && !palette)) return null;
  const space =
    colour === 0 ? '/DeviceGray' : colour === 2 ? '/DeviceRGB' : `[/Indexed /DeviceRGB ${palette.length / 6 - 1} <${palette}>]`;
  return {
    width,
    height,
    orientation: 1,
    entries: `/ColorSpace ${space} /BitsPerComponent ${bits} /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors ${colour === 2 ? 3 : 1} /BitsPerComponent ${bits} /Columns ${width} >>`,
    data: joined(parts),
  };
}

/** Anything else the browser can open, on white paper and the right way up. */
async function redrawn(bytes: Uint8Array): Promise<PagePicture> {
  const file = new Blob([bytes as BlobPart]);
  const jpeg = (await pictureInWorker(file, MAX_PIXELS)) ?? (await redrawnHere(file));
  const picture = jpeg && readJpeg(new Uint8Array(await jpeg.arrayBuffer()));
  if (!picture) throw new Error("This picture can't be opened on this device. Save it as a JPEG or PNG, then add that.");
  return { ...picture, orientation: 1 };
}

/** The same on the page itself, where workers can't draw (Safari before 16.4). */
async function redrawnHere(file: Blob): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (bitmap.width * bitmap.height)));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(bitmap.width * scale));
    canvas.height = Math.max(1, Math.floor(bitmap.height * scale));
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return await new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.92));
  } catch {
    return null;
  }
}

/** How a picture stored in each of the eight Exif ways lands on a page of w × h points. */
function placement(orientation: number, w: number, h: number): number[] {
  switch (orientation) {
    case 2:
      return [-w, 0, 0, h, w, 0];
    case 3:
      return [-w, 0, 0, -h, w, h];
    case 4:
      return [w, 0, 0, -h, 0, h];
    case 5:
      return [0, -h, -w, 0, w, h];
    case 6:
      return [0, -h, w, 0, 0, h];
    case 7:
      return [0, h, w, 0, 0, 0];
    case 8:
      return [0, h, -w, 0, w, 0];
    default:
      return [w, 0, 0, h, 0, 0];
  }
}

function joined(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Just enough of a PDF for pages of one picture each. Objects 1 and 2 are its root. */
class PdfWriter {
  private parts: Uint8Array[] = [];
  private length = 0;
  private offsets: number[] = [];
  private pages: number[] = [];
  private next = 3;

  constructor() {
    this.write('%PDF-1.7\n');
    // A line of high bytes, by which programs tell the file isn't text.
    this.write(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  }

  addPage(picture: PagePicture): void {
    const turned = picture.orientation >= 5;
    const across = turned ? picture.height : picture.width;
    const down = turned ? picture.width : picture.height;
    const pageHeight = (PAGE_WIDTH * down) / across;
    const [image, content, page] = [this.next++, this.next++, this.next++];
    this.object(
      image,
      `<< /Type /XObject /Subtype /Image /Width ${picture.width} /Height ${picture.height} ${picture.entries} /Length ${picture.data.length} >>`,
      picture.data,
    );
    const matrix = placement(picture.orientation, PAGE_WIDTH, pageHeight).map((v) => v.toFixed(2)).join(' ');
    const draw = new TextEncoder().encode(`q ${matrix} cm /Im0 Do Q\n`);
    this.object(content, `<< /Length ${draw.length} >>`, draw);
    this.object(
      page,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${pageHeight.toFixed(2)}] /Resources << /XObject << /Im0 ${image} 0 R >> >> /Contents ${content} 0 R >>`,
    );
    this.pages.push(page);
  }

  finish(): Uint8Array {
    this.object(1, '<< /Type /Catalog /Pages 2 0 R >>');
    this.object(2, `<< /Type /Pages /Kids [${this.pages.map((p) => `${p} 0 R`).join(' ')}] /Count ${this.pages.length} >>`);
    const xref = this.length;
    this.write(`xref\n0 ${this.next}\n0000000000 65535 f \n`);
    for (let n = 1; n < this.next; n++) this.write(`${String(this.offsets[n]).padStart(10, '0')} 00000 n \n`);
    this.write(`trailer\n<< /Size ${this.next} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return joined(this.parts);
  }

  private object(n: number, body: string, stream?: Uint8Array): void {
    this.offsets[n] = this.length;
    this.write(`${n} 0 obj\n${body}\n`);
    if (stream) {
      this.write('stream\n');
      this.write(stream);
      this.write('\nendstream\n');
    }
    this.write('endobj\n');
  }

  private write(part: string | Uint8Array): void {
    const bytes = typeof part === 'string' ? new TextEncoder().encode(part) : part;
    this.parts.push(bytes);
    this.length += bytes.length;
  }
}
