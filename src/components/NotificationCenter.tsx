import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Bell,
  CheckCheck,
  MessageSquare,
  Volume2,
  VolumeX,
  X,
  ArrowRight,
  Play,
} from 'lucide-react';
import {
  useNotifications,
  type LiveNotificationItem,
} from '../contexts/NotificationContext.tsx';
import { useFeatureFlags } from '../contexts/FeatureFlagsContext.tsx';

function formatRelativeTime(ms: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 10) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(ms).toLocaleDateString('en-IN');
}

export function NotificationPopupHost() {
  const {
    activePopups,
    dismissPopup,
    markAsRead,
    soundEnabled,
    setSoundEnabled,
    testSound,
  } = useNotifications();
  const { isEnabled } = useFeatureFlags();
  const navigate = useNavigate();

  if (!isEnabled('soundAndPopupNotifications') || activePopups.length === 0) return null;

  const handleOpen = (item: LiveNotificationItem) => {
    markAsRead(item.id);
    dismissPopup(item.id);
    if (item.targetPath && item.targetPath !== '#stay') {
      navigate(item.targetPath);
    }
  };

  return (
    <div
      aria-live="assertive"
      className="pointer-events-none fixed inset-x-3 top-16 z-50 flex flex-col gap-3 sm:inset-x-auto sm:right-5 sm:top-20 sm:w-[400px]"
    >
      {activePopups.map((item) => {
        const isEmergency = item.kind === 'emergency';
        const isMessage = item.kind === 'message';
        return (
          <div
            key={item.id}
            role="alert"
            className={`pointer-events-auto overflow-hidden rounded-2xl border bg-white shadow-2xl transition-all ${
              isEmergency
                ? 'border-red-500 ring-2 ring-red-200'
                : isMessage
                  ? 'border-[#168B8B] ring-1 ring-[#168B8B]/20'
                  : 'border-[#FFC900] ring-1 ring-[#FFC900]/40'
            }`}
          >
            <div
              className={`flex items-center justify-between px-4 py-2 text-[11px] font-bold uppercase tracking-wider ${
                isEmergency
                  ? 'bg-red-600 text-white'
                  : isMessage
                    ? 'bg-[#168B8B] text-white'
                    : 'bg-[#0B1D33] text-[#FFC900]'
              }`}
            >
              <div className="flex items-center gap-1.5">
                {isEmergency ? (
                  <AlertTriangle className="h-3.5 w-3.5" />
                ) : isMessage ? (
                  <MessageSquare className="h-3.5 w-3.5" />
                ) : (
                  <Bell className="h-3.5 w-3.5" />
                )}
                <span>
                  {isEmergency
                    ? 'Emergency Alert'
                    : isMessage
                      ? 'New Message Received'
                      : 'Vehicle QR Alert'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => dismissPopup(item.id)}
                className="rounded p-0.5 opacity-90 hover:opacity-100"
                aria-label="Close alert popup"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="p-4">
              <p className="font-display text-sm font-bold text-[#0B1D33]">
                {item.title}
              </p>
              {item.subtitle && (
                <p className="mt-0.5 text-xs font-medium text-[#168B8B]">
                  {item.subtitle}
                </p>
              )}
              <p className="mt-1.5 line-clamp-3 text-xs leading-relaxed text-[#475569]">
                {item.body}
              </p>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#E2E8F0] pt-3">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void testSound(item.kind)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#F5F7FA] px-2.5 py-1.5 text-[11px] font-semibold text-[#0B1D33] hover:bg-slate-200"
                    title="Replay notification sound"
                  >
                    <Play className="h-3 w-3" />
                    Sound
                  </button>
                  <button
                    type="button"
                    onClick={() => setSoundEnabled(!soundEnabled)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] px-2 py-1.5 text-[11px] font-medium text-[#64748B] hover:text-[#0B1D33]"
                    title={soundEnabled ? 'Mute alert sounds' : 'Unmute alert sounds'}
                  >
                    {soundEnabled ? (
                      <Volume2 className="h-3.5 w-3.5 text-[#168B8B]" />
                    ) : (
                      <VolumeX className="h-3.5 w-3.5 text-red-600" />
                    )}
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => dismissPopup(item.id)}
                    className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#64748B] hover:text-[#0B1D33]"
                  >
                    Dismiss
                  </button>
                  {item.targetPath !== '#stay' && (
                    <button
                      type="button"
                      onClick={() => handleOpen(item)}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#FFC900] px-3 py-1.5 text-xs font-bold text-[#0B1D33] hover:bg-[#eab800]"
                    >
                      <span>{isMessage ? 'Open Chat' : 'View Alert'}</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function NotificationBellControl() {
  const {
    notifications,
    unreadCount,
    soundEnabled,
    setSoundEnabled,
    audioUnlocked,
    testSound,
    browserNotificationPermission,
    requestBrowserNotifications,
    markAsRead,
    markAllAsRead,
  } = useNotifications();
  const { isEnabled } = useFeatureFlags();
  const soundPopupsEnabled = isEnabled('soundAndPopupNotifications');
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    if (!open) return;
    const onOutsideClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutsideClick);
    return () => document.removeEventListener('mousedown', onOutsideClick);
  }, [open]);

  const handleItemClick = (item: LiveNotificationItem) => {
    markAsRead(item.id);
    setOpen(false);
    if (item.targetPath && item.targetPath !== '#stay') {
      navigate(item.targetPath);
    }
  };

  return (
    <div ref={containerRef} className="relative flex items-center gap-2">
      {/* One-tap Sound Toggle */}
      {soundPopupsEnabled && (
        <button
          type="button"
          onClick={() => {
            const next = !soundEnabled;
            setSoundEnabled(next);
            if (next) void testSound('message');
          }}
          className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold transition-colors ${
            soundEnabled
              ? 'border-[#E2E8F0] bg-[#F5F7FA] text-[#0B1D33] hover:bg-slate-200'
              : 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
          }`}
          title={soundEnabled ? 'Alert & chat sound enabled (click to mute)' : 'Alert & chat sound muted (click to enable)'}
        >
          {soundEnabled ? (
            <Volume2 className="h-4 w-4 text-[#168B8B]" />
          ) : (
            <VolumeX className="h-4 w-4 text-red-600" />
          )}
          <span className="hidden sm:inline">
            {soundEnabled ? (audioUnlocked ? 'Sound On' : 'Tap Sound') : 'Muted'}
          </span>
        </button>
      )}

      {/* Notification Bell Popover Trigger */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="relative inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#E2E8F0] bg-white text-[#0B1D33] hover:bg-[#F5F7FA]"
        aria-label="Open notifications"
      >
        <Bell className="h-4 w-4" />
        {unreadCount > 0 && (
          <span className="absolute -right-1 -top-1 flex h-5 min-w-[20px] items-center justify-center rounded-full bg-red-600 px-1 font-mono-tabular text-[10px] font-extrabold text-white">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-12 z-50 w-80 sm:w-96 overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-2xl">
          <div className="flex items-center justify-between border-b border-[#E2E8F0] bg-[#F5F7FA] px-4 py-3">
            <div>
              <p className="font-display text-sm font-bold text-[#0B1D33]">
                Live Alerts & Messages
              </p>
              <p className="text-[11px] text-[#64748B]">
                {unreadCount > 0 ? `${unreadCount} unread` : 'All caught up'}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              {soundPopupsEnabled && (
                <button
                  type="button"
                  onClick={() => void testSound('alert')}
                  className="rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0B1D33] hover:bg-slate-100"
                >
                  Test Sound
                </button>
              )}
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={markAllAsRead}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold text-[#168B8B] hover:bg-teal-50"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  Read all
                </button>
              )}
            </div>
          </div>

          {browserNotificationPermission === 'default' && (
            <div className="flex items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-[11px] text-amber-900">
              <span>Allow browser popup notifications when tab is minimized?</span>
              <button
                type="button"
                onClick={() => void requestBrowserNotifications()}
                className="shrink-0 rounded-md bg-[#0B1D33] px-2.5 py-1 font-bold text-white"
              >
                Allow
              </button>
            </div>
          )}

          <div className="max-h-80 divide-y divide-[#E2E8F0] overflow-y-auto">
            {notifications.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#64748B]">
                No live alerts or chat messages yet. Incoming QR alerts and replies will pop up here with sound.
              </div>
            ) : (
              notifications.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleItemClick(item)}
                  className={`flex w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-[#F5F7FA] ${
                    !item.read ? 'bg-[#FFFBEB]/60' : 'bg-white'
                  }`}
                >
                  <span
                    className={`mt-1 h-2 w-2 shrink-0 rounded-full ${
                      item.kind === 'emergency'
                        ? 'bg-red-600'
                        : item.kind === 'message'
                          ? 'bg-[#168B8B]'
                          : 'bg-[#FFC900]'
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate font-display text-xs font-bold text-[#0B1D33]">
                        {item.title}
                      </p>
                      <span className="shrink-0 text-[10px] text-[#64748B]">
                        {formatRelativeTime(item.createdAtMs)}
                      </span>
                    </div>
                    {item.subtitle && (
                      <p className="truncate text-[11px] font-medium text-[#168B8B]">
                        {item.subtitle}
                      </p>
                    )}
                    <p className="mt-0.5 line-clamp-2 text-xs text-[#64748B]">
                      {item.body}
                    </p>
                  </div>
                </button>
              ))
            )}
          </div>

          <div className="flex items-center justify-between border-t border-[#E2E8F0] bg-[#F5F7FA] px-4 py-2.5 text-xs font-semibold">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                navigate('/dashboard/alerts');
              }}
              className="text-[#0B1D33] hover:underline"
            >
              All Alerts
            </button>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                navigate('/dashboard/messages');
              }}
              className="text-[#168B8B] hover:underline"
            >
              Open Inbox
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
