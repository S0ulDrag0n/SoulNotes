'use client';

import { useNotifications } from '@/contexts/NotificationContext';
import type { NotificationType } from '@/types/notifications';

const typeStyles: Record<NotificationType, { accent: string; iconBg: string }> = {
  xp: {
    accent: 'border-l-[var(--sn-warn)]',
    iconBg: 'bg-[var(--sn-warn-bg)]',
  },
  achievement: {
    accent: 'border-l-[var(--sn-accent)]',
    iconBg: 'bg-[var(--sn-accent-bg)]',
  },
  'level-up': {
    accent: 'border-l-[var(--sn-accent-2)]',
    iconBg: 'bg-[var(--sn-accent-bg)]',
  },
  streak: {
    accent: 'border-l-[var(--sn-warn)]',
    iconBg: 'bg-[var(--sn-warn-bg)]',
  },
  debug: {
    accent: 'border-l-[var(--sn-border-strong)]',
    iconBg: 'bg-[var(--sn-surface-2)]',
  },
};

export function NotificationToast() {
  const { notifications, removeNotification } = useNotifications();

  if (notifications.length === 0) return null;

  return (
    <div className="fixed left-3 right-3 top-3 z-50 flex flex-col gap-2 sm:left-auto sm:right-4 sm:top-4 sm:max-w-sm">
      {notifications.map((notification) => {
        const styles = typeStyles[notification.type];
        
        return (
          <div
            key={notification.id}
            className={`animate-slide-in-right sn-card flex cursor-pointer items-start gap-3 border-l-4 p-4 ${styles.accent}`}
            onClick={() => removeNotification(notification.id)}
          >
            {notification.icon && (
              <div className={`flex-shrink-0 rounded-xl p-2 ${styles.iconBg}`}>
                <span className="text-xl" aria-hidden="true">{notification.icon}</span>
              </div>
            )}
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
              ✕
            </button>
          </div>
        );
      })}
    </div>
  );
}
