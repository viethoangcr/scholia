export interface EditorAnchor {
  id: string;
  start: number;
  end: number;
  quote: string;
}

/** Pins anchors to the synced text: exact offsets if the doc still equals the reader's head, else nearest quote. */
export function locateAnchors(text: string, base: string, anchors: EditorAnchor[]): { start: number; end: number }[] {
  return anchors.flatMap((a) => {
    if (text === base) return [{ start: a.start, end: a.end }];
    let best = -1;
    for (let i = text.indexOf(a.quote); i !== -1; i = text.indexOf(a.quote, i + 1)) {
      if (best === -1 || Math.abs(i - a.start) < Math.abs(best - a.start)) best = i;
    }
    return best === -1 ? [] : [{ start: best, end: best + a.quote.length }];
  });
}
