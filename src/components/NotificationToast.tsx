'use client';

import type { ComponentType } from 'react';
import { useNotifications } from '@/contexts/NotificationContext';
import type { NotificationType } from '@/types/notifications';
import {
  BugIcon,
  FlameIcon,
  SparklesIcon,
  TrophyIcon,
  XIcon,
  ZapIcon,
  type IconProps,
} from '@/components/icons';

const typeStyles: Record<
  NotificationType,
  { accent: string; iconBg: string; iconColor: string; Icon: ComponentType<IconProps> }
> = {
  xp: {
    accent: 'border-l-[var(--sn-warn)]',
    iconBg: 'bg-[var(--sn-warn-bg)]',
    iconColor: 'text-[var(--sn-warn)]',
    Icon: ZapIcon,
  },
  achievement: {
    accent: 'border-l-[var(--sn-accent)]',
    iconBg: 'bg-[var(--sn-accent-bg)]',
    iconColor: 'text-[var(--sn-accent)]',
    Icon: TrophyIcon,
  },
  'level-up': {
    accent: 'border-l-[var(--sn-accent-2)]',
    iconBg: 'bg-[var(--sn-accent-bg)]',
    iconColor: 'text-[var(--sn-accent-2)]',
    Icon: SparklesIcon,
  },
  streak: {
    accent: 'border-l-[var(--sn-warn)]',
    iconBg: 'bg-[var(--sn-warn-bg)]',
    iconColor: 'text-[var(--sn-warn)]',
    Icon: FlameIcon,
  },
  debug: {
    accent: 'border-l-[var(--sn-border-strong)]',
    iconBg: 'bg-[var(--sn-surface-2)]',
    iconColor: 'text-[var(--sn-muted)]',
    Icon: BugIcon,
  },
};

export function NotificationToast() {
  const { notifications, removeNotification } = useNotifications();

  if (notifications.length === 0) return null;

  return (
    <div className="fixed left-3 right-3 top-3 z-50 flex flex-col gap-2 sm:left-auto sm:right-4 sm:top-4 sm:max-w-sm">
      {notifications.map((notification) => {
        const styles = typeStyles[notification.type];
        const Icon = styles.Icon;
        
        return (
          <div
            key={notification.id}
            className={`animate-slide-in-right sn-card flex cursor-pointer items-start gap-3 border-l-4 p-4 ${styles.accent}`}
            onClick={() => removeNotification(notification.id)}
          >
            <div className={`flex-shrink-0 rounded-xl p-2 ${styles.iconBg} ${styles.iconColor}`} aria-hidden="true">
              <Icon size={18} />
            </div>
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-[var(--sn-ink)]">
                {notification.title}
              </p>
              <p className="text-sm sn-muted">
                {notification.message}
              </p>
            </div>
            <button
              type="button"
              aria-label="Dismiss notification"
              className="flex-shrink-0 rounded-lg p-1 sn-faint transition-colors hover:bg-[var(--sn-surface-2)] hover:text-[var(--sn-ink)]"
              onClick={(e) => {
                e.stopPropagation();
                removeNotification(notification.id);
              }}
            >
              <XIcon size={15} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
