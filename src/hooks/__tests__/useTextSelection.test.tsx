// Tests for useTextSelection hook

import { renderHook, render, fireEvent, screen, act } from '@testing-library/react';
import { useTextSelection } from '../useTextSelection';

describe('useTextSelection', () => {
  it('should return null selection initially', () => {
    const { result } = renderHook(() => useTextSelection());
    
    expect(result.current.selection).toBeNull();
    expect(result.current.selectionRef.current).toBeNull();
    expect(typeof result.current.clearSelection).toBe('function');
  });

  it('should clear selection when clearSelection is called', () => {
    const { result } = renderHook(() => useTextSelection());
    
    // Even if we had a selection, clearSelection should reset it
    act(() => {
      result.current.clearSelection();
    });
    
    expect(result.current.selection).toBeNull();
  });

  it('should provide a ref for the selection container', () => {
    const { result } = renderHook(() => useTextSelection());
    
    expect(result.current.selectionRef).toBeDefined();
    expect(result.current.selectionRef.current).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Selection LOCATION + context quality (2026-12-14 select-text audit).
// The old code located the selection with fullText.indexOf(selectedText) —
// the FIRST occurrence — so selecting a repeated word extracted (and saved)
// the context of the wrong sentence. These drive the real event flow:
// container mousedown -> document mouseup -> (10ms debounce) -> selection.
// ---------------------------------------------------------------------------
describe('useTextSelection — where the selection actually is', () => {
  function Harness({ text }: { text: string }) {
    const { selection, selectionRef } = useTextSelection();
    return (
      <div ref={selectionRef} data-testid="box">
        {text}
        <div data-testid="out">
          {selection ? JSON.stringify(selection) : ''}
        </div>
      </div>
    );
  }

  // jsdom ships no Range.getBoundingClientRect — stub it so the hook's
  // viewport-flip math is testable.
  async function selectViaMouse(start: number, end: number, rectTop = 400) {
    const proto = Range.prototype as unknown as {
      getBoundingClientRect: () => DOMRect;
    };
    proto.getBoundingClientRect = () =>
      ({ left: 10, top: rectTop, width: 20, height: 20 }) as DOMRect;

    const box = screen.getByTestId('box');
    const textNode = box.childNodes[0];
    const range = document.createRange();
    range.setStart(textNode, start);
    range.setEnd(textNode, end);
    const winSel = window.getSelection();
    winSel?.removeAllRanges();
    winSel?.addRange(range);

    fireEvent.mouseDown(box);
    await act(async () => {
      fireEvent.mouseUp(document);
      await new Promise((r) => setTimeout(r, 30)); // hook debounce
    });

    const out = screen.getByTestId('out').textContent;
    return out ? (JSON.parse(out) as { selectedText: string; context: string; position: { below?: boolean } }) : null;
  }

  it('extracts context around the ACTUAL occurrence of a repeated word, not indexOf() first match', async () => {
    //           0         1         2         3         4
    //           0123456789012345678901234567890123456789012
    const text = 'one two three alpha five six seven alpha nine ten';
    render(<Harness text={text} />);

    const sel = await selectViaMouse(35, 40); // the SECOND "alpha"

    expect(sel).not.toBeNull();
    expect(sel!.selectedText).toBe('alpha');
    // Correct: words around index 35. The indexOf bug would anchor at 14 and
    // produce 'one two three alpha five six seven alpha nine' instead.
    expect(sel!.context).toBe('three alpha five six seven alpha nine ten');
  });

  it('caps space-less (CJK) runs so the whole transcript cannot leak into the prompt', async () => {
    const text = '字'.repeat(500) + ' target ' + '字'.repeat(500);
    render(<Harness text={text} />);

    const sel = await selectViaMouse(501, 507); // "target"

    expect(sel).not.toBeNull();
    // Word-splitting is useless without spaces; the char cap must hold:
    // 200 before + ' target ' + 200 after = 408. (Old code: ~1008.)
    expect(sel!.context).toHaveLength(408);
    expect(sel!.context).toContain('target');
  });

  it('flags the popup to flip BELOW a selection near the viewport top', async () => {
    render(<Harness text="select this phrase near the top of the window" />);

    const high = await selectViaMouse(7, 11, 100); // rect.top 100 < 320
    expect(high!.position.below).toBe(true);

    const low = await selectViaMouse(7, 11, 400); // room above
    expect(low!.position.below).toBe(false);
  });
});