"""Makes test libraries and test scores for the benchmark: made-up music, nothing real.

    pip install pymupdf pillow
    python perf/make-library.py <folder> library 1000      one .foliolib with 1000 scores
    python perf/make-library.py <folder> files             one PDF or image of every awkward kind

A library mixes engraved scores of 1 to 40 pages with scans, and some carry markings. Write to
a folder outside the repository. See perf/README.md.
"""
import io
import json
import math
import os
import random
import struct
import sys

import pymupdf
from PIL import Image, ImageDraw, ImageFilter

LETTER = (612, 792)
COMPOSERS = ['Bach', 'Beethoven', 'Brahms', 'Chopin', 'Debussy', 'Fauré', 'Grieg', 'Händel', 'Liszt', 'Mozart',
             'Prokofiev', 'Rachmaninoff', 'Ravel', 'Satie', 'Schubert', 'Schumann', 'Scriabin', 'Tchaikovsky', '久石譲', '']
FORMS = ['Ballade', 'Étude', 'Fugue', 'Impromptu', 'Mazurka', 'Nocturne', 'Partita', 'Prelude', 'Rondo', 'Scherzo',
         'Sonata', 'Suite', 'Toccata', 'Waltz', 'Intermezzo', 'Rhapsody']


def staves(rng, w, h, dense):
    """Where the music goes: (staff tops, line gap, note positions)."""
    gap = h / 165
    tops = [h * 0.12 + i * gap * (13 if dense else 17) for i in range(10 if dense else 7)]
    tops = [t for t in tops if t + 4 * gap < h * 0.95]
    notes = []
    for t in tops:
        x = w * 0.12
        while x < w * 0.92:
            notes.append((x, t + rng.randint(-2, 10) * gap / 2, t, rng.random() < 0.5))
            x += w * (0.012 if dense else 0.024)
    return tops, gap, notes


def engraved_page(page, rng, number, title, dense=False):
    w, h = page.rect.width, page.rect.height
    tops, gap, notes = staves(rng, w, h, dense)
    if number == 1:
        page.insert_text((w * 0.3, h * 0.07), title[:40].encode('latin1', 'replace').decode('latin1'), fontsize=h / 40)
    s = page.new_shape()
    for t in tops:
        for i in range(5):
            s.draw_line((w * 0.08, t + i * gap), (w * 0.94, t + i * gap))
    s.finish(width=gap * 0.13)
    for x, y, _, up in notes:
        s.draw_oval(pymupdf.Rect(x - gap * 0.62, y - gap * 0.42, x + gap * 0.62, y + gap * 0.42))
    s.finish(fill=(0, 0, 0), width=0.1)
    for x, y, _, up in notes:
        dx = gap * 0.6 if up else -gap * 0.6
        s.draw_line((x + dx, y), (x + dx, y - 3.4 * gap if up else y + 3.4 * gap))
    s.finish(width=gap * 0.16)
    s.commit()
    page.insert_text((w * 0.5, h * 0.98), str(number), fontsize=h / 80)


def engraved(rng, pages, title, size=LETTER, dense=False):
    doc = pymupdf.open()
    for n in range(1, pages + 1):
        engraved_page(doc.new_page(width=size[0], height=size[1]), rng, n, title, dense)
    return doc.tobytes(deflate=True, garbage=1)


def picture(rng, w, h, mode='L', noise=True):
    """A page as a scanner or a camera sees it."""
    img = Image.new('L', (w, h), 250)
    d = ImageDraw.Draw(img)
    tops, gap, notes = staves(rng, w, h, True)
    for t in tops:
        for i in range(5):
            d.line((w * 0.08, t + i * gap, w * 0.94, t + i * gap), fill=20, width=max(1, round(gap * 0.13)))
    for x, y, _, up in notes:
        d.ellipse((x - gap * 0.62, y - gap * 0.42, x + gap * 0.62, y + gap * 0.42), fill=10)
        dx = gap * 0.6 if up else -gap * 0.6
        d.line((x + dx, y, x + dx, y - 3.4 * gap if up else y + 3.4 * gap), fill=10, width=max(1, round(gap * 0.16)))
    if noise:
        grain = Image.effect_noise((w // 4, h // 4), 26).resize((w, h))
        img = Image.blend(img, grain, 0.07)
    if mode == '1':
        return img.point(lambda v: 255 if v > 128 else 0).convert('1')
    if mode == 'RGB':
        tint = Image.merge('RGB', (img, img.point(lambda v: int(v * 0.96)), img.point(lambda v: int(v * 0.86))))
        return tint.filter(ImageFilter.GaussianBlur(0.6))
    return img


def encoded(img, kind, **options):
    out = io.BytesIO()
    img.save(out, kind, **options)
    return out.getvalue()


def scanned(rng, pages, w, h, mode, kind, **options):
    doc = pymupdf.open()
    # A few different pictures are enough: making hundreds would take minutes.
    pictures = [encoded(picture(rng, w, h, mode), kind, **options) for _ in range(min(pages, 3))]
    for n in range(pages):
        page = doc.new_page(width=LETTER[0], height=LETTER[0] * h / w)
        page.insert_image(page.rect, stream=pictures[n % len(pictures)])
    return doc.tobytes(garbage=1)


def cover(pdf):
    with pymupdf.open(stream=pdf, filetype='pdf') as doc:
        pix = doc[0].get_pixmap(matrix=pymupdf.Matrix(440 / doc[0].rect.width, 440 / doc[0].rect.width))
        return encoded(Image.frombytes('RGB', (pix.width, pix.height), pix.samples), 'WEBP', quality=80), len(doc)


def strokes(rng, pages, count):
    out = []
    for i in range(count):
        x, y = rng.uniform(0.1, 0.8), rng.uniform(0.1, 0.9)
        pts = [{'x': x + k * 0.002, 'y': y + 0.01 * math.sin(k / 3), 'pressure': 0.5} for k in range(40)]
        out.append({'id': f'st-{rng.getrandbits(48):x}', 'page': rng.randint(1, pages), 'tool': 'pen', 'layer': 'over',
                    'color': '#e11d48', 'width': 2, 'opacity': 1, 'points': pts})
    return out


def make_library(folder, count):
    import base64
    rng = random.Random(count)
    # Music for every kind once, then used under many titles: each file is still its own (a
    # trailing comment makes the bytes, and so the fingerprint, different).
    kinds = [(engraved(rng, p, f'Piece {p}', dense=p % 2 == 0), 10) for p in (1, 2, 3, 4, 6, 8, 12, 20, 40)]
    kinds.append((scanned(rng, 3, 2550, 3300, 'L', 'JPEG', quality=70), 4))
    kinds.append((scanned(rng, 6, 5100, 6600, '1', 'PNG'), 4))
    kinds = [(pdf, weight, *cover(pdf)) for pdf, weight in kinds]
    now = 1_780_000_000_000
    scores, blobs = [], []
    for i in range(count):
        pdf, _, thumb, pages = rng.choices(kinds, [k[1] for k in kinds])[0]
        body = pdf + f'\n% copy {i}\n'.encode()
        composer = rng.choice(COMPOSERS)
        marks = strokes(rng, pages, rng.randint(20, 400)) if rng.random() < 0.08 else []
        scores.append({'pdfByteLength': len(body), 'record': {
            'id': f'made-{count}-{i}', 'title': f'{rng.choice(FORMS)} No. {i + 1} in {rng.choice("ABCDEFG")}', 'composer': composer,
            'arranger': '', 'artist': '', 'instrumentation': rng.choice(['Piano', 'Violin', 'Cello', '']),
            'tags': rng.sample(['recital', 'lesson', 'sight-reading', 'jazz', 'duet'], rng.randint(0, 2)),
            'favorite': rng.random() < 0.05, 'playlistIds': [], 'pageCount': pages, 'addedAt': now - i * 3_600_000,
            'lastOpenedAt': now - i * 60_000 if i < 40 else 0, 'lastCursor': 0,
            'thumbnailDataUrl': 'data:image/webp;base64,' + base64.b64encode(thumb).decode(),
            'layout': {'pagesPerView': 1, 'orientation': 'horizontal', 'flipStep': 1},
            'annotations': {'strokes': marks, 'stickers': [], 'textLabels': []}, 'jumpMarkers': [],
            'annotationsVisible': True, 'practiceLog': [], 'sourceKind': 'pdf'}})
        blobs.append(body)
    head = json.dumps({'version': 1, 'kind': 'backup', 'exportedAt': now, 'playlists': [], 'customTags': [], 'scores': scores}).encode()
    path = os.path.join(folder, f'made-{count}.foliolib')
    with open(path, 'wb') as f:
        f.write(b'FOLIOLIB' + struct.pack('<I', len(head)) + head)
        for b in blobs:
            f.write(b)
    print(path, f'{os.path.getsize(path) / 1e6:.0f} MB')


def make_files(folder):
    rng = random.Random(7)
    landscape = (LETTER[1], LETTER[0])

    def sideways():
        with pymupdf.open(stream=engraved(rng, 4, 'Turned pages'), filetype='pdf') as doc:
            for i, page in enumerate(doc):
                page.set_rotation([0, 90, 180, 270][i])
            return doc.tobytes()

    def mixed():
        doc = pymupdf.open()
        for n, size in enumerate([LETTER, landscape, (420, 595), (842, 1191), LETTER], 1):
            engraved_page(doc.new_page(width=size[0], height=size[1]), rng, n, 'Mixed sizes')
        return doc.tobytes(deflate=True)

    photo = picture(rng, 3024, 4032, 'RGB')
    exif = Image.Exif()
    exif[0x0112] = 6  # held upright: the picture is stored lying down and says "turn me"
    whole = engraved(rng, 5, 'Whole')
    files = {
        '01-one-page.pdf': engraved(rng, 1, 'One page'),
        '02-dense-30-pages.pdf': engraved(rng, 30, 'Dense', dense=True),
        '03-book-600-pages.pdf': engraved(rng, 600, 'Songbook'),
        '04-book-2000-pages.pdf': engraved(rng, 2000, 'Complete works'),
        '05-scan-gray-300dpi-40-pages.pdf': scanned(rng, 40, 2550, 3300, 'L', 'JPEG', quality=75),
        '06-scan-black-white-600dpi.pdf': scanned(rng, 20, 5100, 6600, '1', 'PNG'),
        '07-scan-colour-600dpi.pdf': scanned(rng, 4, 5100, 6600, 'RGB', 'JPEG', quality=80),
        '08-poster-a0.pdf': engraved(rng, 2, 'Poster', size=(2384, 3370), dense=True),
        '09-tiny-page.pdf': engraved(rng, 2, 'Tiny', size=(200, 260)),
        '10-landscape.pdf': engraved(rng, 6, 'Landscape', size=landscape),
        '11-long-strip.pdf': engraved(rng, 1, 'Strip', size=(612, 6000)),
        '12-mixed-sizes.pdf': mixed(),
        '13-turned-pages.pdf': sideways(),
        '20-photo-12mp.jpg': encoded(photo, 'JPEG', quality=88),
        '21-photo-turned.jpg': encoded(photo.rotate(90, expand=True), 'JPEG', quality=88, exif=exif),
        '22-photo-48mp.jpg': encoded(picture(rng, 6048, 8064, 'RGB'), 'JPEG', quality=80),
        '23-screenshot.png': encoded(picture(rng, 1668, 2388, 'L', noise=False), 'PNG'),
        '24-see-through.png': encoded(Image.merge('LA', (Image.new('L', (1200, 1600), 0), picture(rng, 1200, 1600, 'L', noise=False).point(lambda v: 255 - v))), 'PNG'),
        '25-picture.webp': encoded(picture(rng, 1700, 2200, 'RGB'), 'WEBP', quality=80),
        '30-cut-short.pdf': whole[: len(whole) // 2],
        '31-not-a-pdf.pdf': b'This is a text file with the wrong name.\n' * 20,
        '32-empty.pdf': b'',
    }
    for name, data in files.items():
        with open(os.path.join(folder, name), 'wb') as f:
            f.write(data)
        print(f'{name:38} {len(data) / 1e6:7.2f} MB')


if __name__ == '__main__':
    if len(sys.argv) < 3 or sys.argv[2] not in ('library', 'files'):
        sys.exit(__doc__)
    os.makedirs(sys.argv[1], exist_ok=True)
    if sys.argv[2] == 'files':
        make_files(sys.argv[1])
    else:
        for n in sys.argv[3:]:
            make_library(sys.argv[1], int(n))
