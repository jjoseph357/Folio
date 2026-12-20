import { describe, expect, it } from 'vitest';
import { coverPageOf, picturePage, tagPicturePage } from './coverPage';

const layout = (flipOrder: number[] | null) => ({ pagesPerView: 1, flipStep: 1, orientation: 'horizontal' as const, flipOrder });

describe('cover page', () => {
  it('is the first page of the page order, or page 1', () => {
    expect(coverPageOf({ pageCount: 5, layout: layout(null) })).toBe(1);
    expect(coverPageOf({ pageCount: 5, layout: layout([3, 4, 3, 5]) })).toBe(3);
    expect(coverPageOf({ pageCount: 5, layout: layout([9, 2]) })).toBe(2);
    expect(coverPageOf({ pageCount: 5, layout: layout([]) })).toBe(1);
  });

  it('is carried by the picture itself', () => {
    const plain = 'data:image/webp;base64,AAAA';
    expect(picturePage(plain)).toBe(1);
    expect(picturePage(null)).toBe(1);
    const tagged = tagPicturePage(plain, 3);
    expect(tagged).toBe('data:image/webp;page=3;base64,AAAA');
    expect(picturePage(tagged)).toBe(3);
    expect(tagPicturePage(plain, 1)).toBe(plain);
    expect(picturePage('data:image/jpeg;base64,page=4')).toBe(1);
  });
});
