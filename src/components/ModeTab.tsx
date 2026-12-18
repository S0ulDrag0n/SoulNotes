'use client';

interface ModeTabProps {
  label: string;
  icon: string;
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
      className={`sn-tab flex items-center gap-1.5 ${isActive ? 'sn-tab-active' : ''}`}
      title={label}
    >
      <span aria-hidden="true" className="text-[0.95rem] leading-none">{icon}</span>
      <span className="hidden sm:inline">{label}</span>
    </button>
  );
}
