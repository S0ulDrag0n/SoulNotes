// Source provenance chip shared by the live transcript panel and history view.

import { AudioLinesIcon, MicIcon, VolumeIcon } from '@/components/icons';
import type { TranscriptSource } from '@/types/session';

const SOURCE_META: Record<TranscriptSource, { label: string; title: string; className: string }> = {
  mic: { label: 'Mic', title: 'Microphone', className: 'sn-source-mic' },
  system: { label: 'Speaker', title: 'Speakers / system audio', className: 'sn-source-system' },
  file: { label: 'File', title: 'Uploaded audio / video file', className: 'sn-source-file' },
};

export function SourceBadge({ source }: { source: TranscriptSource }) {
  const meta = SOURCE_META[source];
  if (!meta) return null;
  const Icon = source === 'mic' ? MicIcon : source === 'system' ? VolumeIcon : AudioLinesIcon;
  return (
    <span className={`sn-source-badge shrink-0 ${meta.className}`} title={meta.title}>
      <Icon size={11} />
      {meta.label}
    </span>
  );
}
