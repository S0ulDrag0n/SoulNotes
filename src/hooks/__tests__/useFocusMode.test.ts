// Vitest globals are available - no explicit imports needed
import { renderHook, act } from '@testing-library/react';
import { useFocusMode } from '../useFocusMode';

describe('useFocusMode', () => {
  it('toggles the in-window focus overlay state without native fullscreen', () => {
    const { result } = renderHook(() => useFocusMode());
    expect(result.current.isFocusMode).toBe(false);

    act(() => result.current.enter());
    expect(result.current.isFocusMode).toBe(true);

    act(() => result.current.toggle());
    expect(result.current.isFocusMode).toBe(false);

    act(() => result.current.toggle());
    expect(result.current.isFocusMode).toBe(true);

    act(() => result.current.exit());
    expect(result.current.isFocusMode).toBe(false);
  });
});
