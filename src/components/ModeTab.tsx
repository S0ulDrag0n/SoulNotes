'use client';

import type { ReactNode } from 'react';

interface ModeTabProps {
  label: string;
  icon: ReactNode;
  isActive: boolean;
  onClick: () => void;
}

export function ModeTab({
  label,
  icon,
  isActive,
  onClick,
}: ModeTabProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={isActive ? 'page' : undefined}
      className={`sn-tab flex items-center justify-center gap-1.5 ${isActive ? 'sn-tab-active' : ''}`}
      title={label}
    >
      <span aria-hidden="true" className="flex items-center justify-center">{icon}</span>
      <span className="hidden whitespace-nowrap lg:inline">{label}</span>
    </button>
  );
}
