// Vitest globals are available - no explicit imports needed
import { renderHook, act } from '@testing-library/react';
import { useTranscribeState, useIsRecording, useTranscript } from '../transcribeStore';
import type { TranscriptMessage } from '../types';

// ---------------------------------------------------------------------------
// transcribeStore is the Transcription page's state singleton. The join rule
// in addTranscriptMessage (space-joined rolling transcript) is what the
// translation/summarization triggers consume, and reset() is what mode
// switches rely on — both untested until 2026-12-14.
// ---------------------------------------------------------------------------

function msg(id: string, text: string): TranscriptMessage {
  return { id, text, timestamp: new Date('2026-01-01T00:00:00Z') };
}

beforeEach(() => {
  // The store is a module singleton — wipe it between tests.
  const { result, unmount } = renderHook(() => useTranscribeState());
  act(() => result.current.reset());
  unmount();
});

describe('useTranscribeState', () => {
  it('starts with the documented defaults (dual capture, empty transcript)', () => {
    const { result } = renderHook(() => useTranscribeState());

    expect(result.current.isRecording).toBe(false);
    expect(result.current.isProcessing).toBe(false);
    expect(result.current.captureMode).toBe('dual');
    expect(result.current.selectedMicDevice).toBeNull();
    expect(result.current.selectedSystemDevice).toBeNull();
    expect(result.current.transcript).toBe('');
    expect(result.current.transcriptMessages).toEqual([]);
  });

  it('setters land on their keys only', () => {
    const { result } = renderHook(() => useTranscribeState());

    act(() => {
      result.current.setRecording(true);
      result.current.setProcessing(true);
      result.current.setCaptureMode('microphone');
      result.current.setMicDevice('mic-1');
      result.current.setSystemDevice('spk-1');
    });

    expect(result.current.isRecording).toBe(true);
    expect(result.current.isProcessing).toBe(true);
    expect(result.current.captureMode).toBe('microphone');
    expect(result.current.selectedMicDevice).toBe('mic-1');
    expect(result.current.selectedSystemDevice).toBe('spk-1');
  });

  it('addTranscriptMessage appends the message and space-joins the rolling transcript', () => {
    const { result } = renderHook(() => useTranscribeState());

    act(() => result.current.addTranscriptMessage(msg('1', 'hello')));
    act(() => result.current.addTranscriptMessage(msg('2', 'world')));

    expect(result.current.transcriptMessages.map(m => m.id)).toEqual(['1', '2']);
    expect(result.current.transcript).toBe('hello world');
  });

  it('setTranscript replaces the flat text without touching messages', () => {
    const { result } = renderHook(() => useTranscribeState());

    act(() => result.current.addTranscriptMessage(msg('1', 'hello')));
    act(() => result.current.setTranscript('edited'));

    expect(result.current.transcript).toBe('edited');
    expect(result.current.transcriptMessages).toHaveLength(1);
  });

  it('clearTranscript drops text + messages but keeps recording state', () => {
    const { result } = renderHook(() => useTranscribeState());

    act(() => {
      result.current.setRecording(true);
      result.current.addTranscriptMessage(msg('1', 'hello'));
    });
    act(() => result.current.clearTranscript());

    expect(result.current.transcript).toBe('');
    expect(result.current.transcriptMessages).toEqual([]);
    expect(result.current.isRecording).toBe(true);
  });

  it('reset returns every key to the initial state', () => {
    const { result } = renderHook(() => useTranscribeState());

    act(() => {
      result.current.setRecording(true);
      result.current.setCaptureMode('system');
      result.current.setMicDevice('mic-1');
      result.current.addTranscriptMessage(msg('1', 'hello'));
    });
    act(() => result.current.reset());

    expect(result.current.isRecording).toBe(false);
    expect(result.current.captureMode).toBe('dual');
    expect(result.current.selectedMicDevice).toBeNull();
    expect(result.current.transcript).toBe('');
    expect(result.current.transcriptMessages).toEqual([]);
  });

  it('selector hooks read the same singleton', () => {
    const { result: setter } = renderHook(() => useTranscribeState());
    const { result: isRec } = renderHook(() => useIsRecording());
    const { result: transcript } = renderHook(() => useTranscript());

    act(() => {
      setter.current.setRecording(true);
      setter.current.addTranscriptMessage(msg('1', 'hi'));
    });

    expect(isRec.current).toBe(true);
    expect(transcript.current).toBe('hi');
  });
});
