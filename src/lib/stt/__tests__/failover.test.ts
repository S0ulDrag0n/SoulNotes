// ---------------------------------------------------------------------------
// Failover posture tests — pure decision matrix (server + client share it)
// ---------------------------------------------------------------------------
import { describe, it, expect, afterEach } from 'vitest';
import {
  buildSttFallbackConfig,
  parseConfigBoolean,
  resolveSttEndpoint,
  shouldFailoverToFallback,
  STT_FAILOVER_ATTEMPT_THRESHOLD,
  stripInlineComment,
  type SttFallbackConfig,
} from '../failover';

function fallback(overrides: Partial<SttFallbackConfig> = {}): SttFallbackConfig {
  return {
    enabled: true,
    backendId: 'speaches',
    baseUrl: 'http://127.0.0.1:10301',
    model: 'Systran/faster-whisper-small',
    ...overrides,
  };
}

describe('parseConfigBoolean (line-based YAML values)', () => {
  it('recognizes the true/false word families and digits', () => {
    expect(parseConfigBoolean('true', false)).toBe(true);
    expect(parseConfigBoolean('TRUE', false)).toBe(true);
    expect(parseConfigBoolean('yes', false)).toBe(true);
    expect(parseConfigBoolean('on', false)).toBe(true);
    expect(parseConfigBoolean('1', false)).toBe(true);
    expect(parseConfigBoolean('false', true)).toBe(false);
    expect(parseConfigBoolean('False', true)).toBe(false);
    expect(parseConfigBoolean('no', true)).toBe(false);
    expect(parseConfigBoolean('off', true)).toBe(false);
    expect(parseConfigBoolean('0', true)).toBe(false);
    expect(parseConfigBoolean(0, true)).toBe(false);
    expect(parseConfigBoolean(1, false)).toBe(true);
  });

  it('keeps the default for unset, blank, and unrecognized values', () => {
    expect(parseConfigBoolean(undefined, true)).toBe(true);
    expect(parseConfigBoolean(undefined, false)).toBe(false);
    expect(parseConfigBoolean(null, true)).toBe(true);
    expect(parseConfigBoolean('', true)).toBe(true);
    expect(parseConfigBoolean('   ', false)).toBe(false);
    expect(parseConfigBoolean('maybe', true)).toBe(true);
    expect(parseConfigBoolean('maybe', false)).toBe(false);
  });

  it('tolerates inline comments after the flag', () => {
    expect(parseConfigBoolean('true   # auto-failover', false)).toBe(true);
    expect(parseConfigBoolean('false    # disabled', true)).toBe(false);
  });
});

describe('stripInlineComment', () => {
  it('cuts the comment and trims, but leaves values without comments alone', () => {
    expect(stripInlineComment('true # comment')).toBe('true');
    expect(stripInlineComment('http://127.0.0.1:10301 ')).toBe('http://127.0.0.1:10301');
    expect(stripInlineComment('Systran/faster-whisper-small')).toBe('Systran/faster-whisper-small');
  });
});

describe('buildSttFallbackConfig (flat config keys → posture)', () => {
  it('stays unconfigured (null) without a fallback base URL', () => {
    expect(buildSttFallbackConfig({
      primaryBackendId: 'speaches',
      fallbackBaseUrl: null,
      defaultFallbackModel: 'Systran/faster-whisper-small',
    })).toBeNull();
    expect(buildSttFallbackConfig({
      primaryBackendId: 'speaches',
      fallbackBaseUrl: '   ',
      defaultFallbackModel: 'Systran/faster-whisper-small',
    })).toBeNull();
    // Literal null/~ tokens reaching the builder stay unconfigured too.
    expect(buildSttFallbackConfig({
      primaryBackendId: 'speaches',
      fallbackBaseUrl: 'null',
      defaultFallbackModel: 'Systran/faster-whisper-small',
    })).toBeNull();
  });

  it('defaults enabled to true and fills backend/model from the defaults', () => {
    expect(buildSttFallbackConfig({
      primaryBackendId: 'speaches',
      fallbackBackendId: null,
      fallbackBaseUrl: ' http://127.0.0.1:10301 ',
      fallbackModel: null,
      fallbackOnGpuFailure: undefined,
      defaultFallbackModel: 'Systran/faster-whisper-small',
    })).toEqual(fallback({ backendId: 'speaches' }));
  });

  it('honors the flag when false and keeps the posture reported but disabled', () => {
    expect(buildSttFallbackConfig({
      primaryBackendId: 'speaches',
      fallbackBaseUrl: 'http://127.0.0.1:10301',
      fallbackOnGpuFailure: 'false',
      defaultFallbackModel: 'Systran/faster-whisper-small',
    })).toEqual(fallback({ enabled: false }));
  });

  it('falls the backend id back to the primary backend and strips inline comments', () => {
    expect(buildSttFallbackConfig({
      primaryBackendId: 'speaches',
      fallbackBackendId: '  ',
      fallbackBaseUrl: 'http://127.0.0.1:10301 # CPU sidecar',
      fallbackModel: 'Systran/faster-whisper-small  # medium is the step-up',
      fallbackOnGpuFailure: 'true',
      defaultFallbackModel: 'Systran/faster-whisper-small',
    })).toEqual(fallback({}));
  });
});

describe('resolveSttEndpoint (active endpoint resolution)', () => {
  const primary = { baseUrl: 'http://127.0.0.1:10300', model: 'Systran/faster-whisper-large-v3' };

  it('returns the primary coordinates while the session is on primary', () => {
    expect(resolveSttEndpoint({ primary, fallback: fallback(), active: 'primary' })).toEqual({
      ...primary,
      source: 'primary',
    });
  });

  it('returns the fallback coordinates once the session failed over', () => {
    expect(resolveSttEndpoint({ primary, fallback: fallback(), active: 'fallback' })).toEqual({
      baseUrl: 'http://127.0.0.1:10301',
      model: 'Systran/faster-whisper-small',
      source: 'fallback',
    });
  });

  it('defends in depth: null, disabled, or URL-less fallbacks resolve to primary', () => {
    expect(resolveSttEndpoint({ primary, fallback: null, active: 'fallback' })).toEqual({
      ...primary,
      source: 'primary',
    });
    expect(resolveSttEndpoint({ primary, fallback: fallback({ enabled: false }), active: 'fallback' })).toEqual({
      ...primary,
      source: 'primary',
    });
    expect(resolveSttEndpoint({ primary, fallback: fallback({ baseUrl: '' }), active: 'fallback' })).toEqual({
      ...primary,
      source: 'primary',
    });
  });
});

describe('shouldFailoverToFallback (switch decision matrix)', () => {
  const cfg = fallback();

  it('switches when the fast retry budget is exhausted on the primary', () => {
    expect(STT_FAILOVER_ATTEMPT_THRESHOLD).toBe(3);
    for (let retries = 0; retries < 3; retries++) {
      expect(shouldFailoverToFallback({ retries, activeSource: 'primary', fallback: cfg })).toBe(false);
    }
    expect(shouldFailoverToFallback({ retries: 3, activeSource: 'primary', fallback: cfg })).toBe(true);
    expect(shouldFailoverToFallback({ retries: 10, activeSource: 'primary', fallback: cfg })).toBe(true);
  });

  it('never asks twice: an already-failed-over session stays put', () => {
    expect(shouldFailoverToFallback({ retries: 50, activeSource: 'fallback', fallback: cfg })).toBe(false);
  });

  it('never switches without an enabled, configured fallback', () => {
    expect(shouldFailoverToFallback({ retries: 10, activeSource: 'primary', fallback: null })).toBe(false);
    expect(shouldFailoverToFallback({ retries: 10, activeSource: 'primary', fallback: fallback({ enabled: false }) })).toBe(false);
    expect(shouldFailoverToFallback({ retries: 10, activeSource: 'primary', fallback: fallback({ baseUrl: '' }) })).toBe(false);
  });

  it('honors an explicit threshold (keeps the retry budget in one place)', () => {
    expect(shouldFailoverToFallback({ retries: 1, activeSource: 'primary', fallback: cfg, threshold: 1 })).toBe(true);
    expect(shouldFailoverToFallback({ retries: 1, activeSource: 'primary', fallback: cfg, threshold: 2 })).toBe(false);
  });
});

describe('shouldFailoverToFallback under the STT-error streak (socket-alive, STT-broken primary)', () => {
  // Mirrors the hook contract for the deployed failure mode (Speaches up,
  // STT 500s on an open session): socket reopens keep "succeeding", so the
  // WS-open retry counter never trips and consecutive server-error frames
  // feed this same predicate instead. The capture hook keeps the streak as
  // a ref, resets it on a good transcript frame / successful reconnect /
  // failover switch, and passes it as `retries` with the same threshold.
  const cfg = fallback();

  let streak = 0;
  const serverErrorFrame = () => {
    streak += 1;
    return shouldFailoverToFallback({
      retries: streak,
      activeSource: 'primary',
      fallback: cfg,
      threshold: STT_FAILOVER_ATTEMPT_THRESHOLD,
    });
  };
  const goodTranscriptFrame = () => {
    streak = 0;
  };
  const reconnectSucceeded = () => {
    streak = 0;
  };

  afterEach(() => {
    streak = 0;
  });

  it('flips on the frame that exhausts the budget, not on earlier frames', () => {
    expect(serverErrorFrame()).toBe(false); // streak 1
    expect(serverErrorFrame()).toBe(false); // streak 2
    expect(serverErrorFrame()).toBe(true); // streak 3 — STT_FAILOVER_ATTEMPT_THRESHOLD
    expect(serverErrorFrame()).toBe(true); // stays flipped-on while the session is still on primary
  });

  it('a good transcript frame clears the streak — a fresh full streak is required again', () => {
    serverErrorFrame();
    serverErrorFrame();
    goodTranscriptFrame();
    expect(serverErrorFrame()).toBe(false);
    expect(serverErrorFrame()).toBe(false);
    expect(serverErrorFrame()).toBe(true);
  });

  it('a successful reconnect resets the streak, so the budget must refill', () => {
    serverErrorFrame();
    serverErrorFrame();
    reconnectSucceeded();
    expect(serverErrorFrame()).toBe(false);
    expect(serverErrorFrame()).toBe(false);
    expect(serverErrorFrame()).toBe(true);
  });

  it('error frames on an already-failed-over endpoint never re-trigger the switch', () => {
    for (let streakOnFallback = 1; streakOnFallback <= STT_FAILOVER_ATTEMPT_THRESHOLD + 2; streakOnFallback++) {
      expect(
        shouldFailoverToFallback({
          retries: streakOnFallback,
          activeSource: 'fallback',
          fallback: cfg,
          threshold: STT_FAILOVER_ATTEMPT_THRESHOLD,
        }),
      ).toBe(false);
    }
  });

  it('streak frames never trip the switch without a configured fallback', () => {
    for (let streak = 1; streak <= STT_FAILOVER_ATTEMPT_THRESHOLD + 2; streak++) {
      expect(
        shouldFailoverToFallback({
          retries: streak,
          activeSource: 'primary',
          fallback: null,
          threshold: STT_FAILOVER_ATTEMPT_THRESHOLD,
        }),
      ).toBe(false);
    }
  });
});
