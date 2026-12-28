import { describe, expect, it, vi } from 'vitest';

vi.mock('./pdfRenderer', () => ({ PDFRenderEngine: class {} }));
import { recordingPlace } from './enginePool';

const LETTER = 8.5 / 11;
const at = (width: number, height: number, pages: number, small: boolean, fullScreen = false) =>
  recordingPlace({ width, height: height - (fullScreen ? 0 : 52) }, pages, 'horizontal', fullScreen, LETTER, small);

describe('where the recording’s player goes', () => {
  it('stands beside the pages of an iPad on its side, small or large', () => {
    expect(at(1180, 820, 2, false)).toEqual({ dock: 'side', compact: false });
    expect(at(1180, 820, 2, true)).toEqual({ dock: 'side', compact: true });
  });

  it('stays above the page of an iPad held upright, where a small one gains nothing', () => {
    // Beside it, even the small one made the page narrower than the large one above it.
    for (const pages of [1, 2]) for (const full of [false, true]) {
      expect(at(820, 1180, pages, true, full), `${pages} up`).toEqual({ dock: 'top', compact: false });
    }
  });

  it('is above the page of a phone held upright, with its tools beside it when small', () => {
    expect(at(390, 844, 1, true)).toEqual({ dock: 'top', compact: true });
    expect(at(390, 844, 1, false)).toEqual({ dock: 'top', compact: false });
  });
});
