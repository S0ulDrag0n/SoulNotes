// Vitest globals are available - no explicit imports needed
import { renderHook, act } from '@testing-library/react';
import { MIC_LABEL_PREF_KEY, readMicLabel, useMicLabel, writeMicLabel } from '../useMicLabel';

beforeEach(() => {
  localStorage.clear();
});

describe('useMicLabel', () => {
  it('loads the saved name and persists changes', () => {
    localStorage.setItem(MIC_LABEL_PREF_KEY, '  Andy  ');
    const { result } = renderHook(() => useMicLabel());
    expect(result.current.micLabel).toBe('Andy');

    act(() => result.current.setMicLabel('  Andrea '));
    expect(result.current.micLabel).toBe('Andrea');
    expect(localStorage.getItem(MIC_LABEL_PREF_KEY)).toBe('Andrea');

    act(() => result.current.setMicLabel('   '));
    expect(result.current.micLabel).toBe('');
    expect(localStorage.getItem(MIC_LABEL_PREF_KEY)).toBeNull();
    expect(readMicLabel()).toBe('');
  });

  it('notifies subscribers when another caller writes the name', () => {
    const { result } = renderHook(() => useMicLabel());
    act(() => {
      writeMicLabel('Sam');
    });
    expect(result.current.micLabel).toBe('Sam');
  });
});
