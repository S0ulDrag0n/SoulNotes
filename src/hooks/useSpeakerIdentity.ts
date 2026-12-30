// React binding for the module-level speaker identity service.

import { useCallback, useMemo, useSyncExternalStore } from 'react';
import {
  deleteSpeaker,
  getSpeakerIdentityServerSnapshot,
  getSpeakerIdentitySnapshot,
  renameSpeaker,
  setSpeakerIdentityEnabled,
  speakerLabelOf,
  speakerNameOf,
  subscribeToSpeakerIdentity,
} from '@/lib/speaker/identity-service';

export function useSpeakerIdentity() {
  const snapshot = useSyncExternalStore(
    subscribeToSpeakerIdentity,
    getSpeakerIdentitySnapshot,
    getSpeakerIdentityServerSnapshot,
  );

  // Identity changes with the voiceprint list, so memoised panels re-render
  // when a voice is named (the label function itself reads live module state).
  const speakerLabel = useCallback((id: string) => speakerLabelOf(id), [snapshot.voiceprints]);
  const speakerName = useCallback((id: string) => speakerNameOf(id), [snapshot.voiceprints]);

  return useMemo(
    () => ({
      ...snapshot,
      speakerLabel,
      speakerName,
      setEnabled: setSpeakerIdentityEnabled,
      rename: renameSpeaker,
      remove: deleteSpeaker,
    }),
    [snapshot, speakerLabel, speakerName],
  );
}
