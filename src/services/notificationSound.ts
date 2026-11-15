export type NotificationSoundKind = 'alert' | 'emergency' | 'message';

const SOUND_ENABLED_KEY = 'carping_sound_enabled';
const SOUND_VOLUME_KEY = 'carping_sound_volume';

let audioCtx: AudioContext | null = null;
let gestureListenersAttached = false;
let unlocked = false;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  return audioCtx;
}

export function isSoundEnabledStored(): boolean {
  try {
    const val = localStorage.getItem(SOUND_ENABLED_KEY);
    return val === null ? true : val === 'true';
  } catch {
    return true;
  }
}

export function setSoundEnabledStored(enabled: boolean): void {
  try {
    localStorage.setItem(SOUND_ENABLED_KEY, String(enabled));
  } catch {
    // Ignore storage quota errors
  }
}

export function getSoundVolumeStored(): number {
  try {
    const raw = localStorage.getItem(SOUND_VOLUME_KEY);
    const parsed = raw ? Number(raw) : 0.85;
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) return parsed;
    return 0.85;
  } catch {
    return 0.85;
  }
}

export function setSoundVolumeStored(vol: number): void {
  try {
    const clamped = Math.min(Math.max(vol, 0), 1);
    localStorage.setItem(SOUND_VOLUME_KEY, String(clamped));
  } catch {
    // Ignore storage errors
  }
}

export async function unlockNotificationAudio(): Promise<boolean> {
  const ctx = getAudioContext();
  if (!ctx) return false;
  try {
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    unlocked = ctx.state === 'running';
    return unlocked;
  } catch {
    return false;
  }
}

export function isAudioUnlocked(): boolean {
  if (audioCtx && audioCtx.state === 'running') {
    unlocked = true;
  }
  return unlocked;
}

export function attachAudioUnlockListeners(onUnlock?: (isUnlocked: boolean) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handleGesture = () => {
    void unlockNotificationAudio().then((ok) => {
      if (ok && onUnlock) onUnlock(true);
    });
  };
  if (!gestureListenersAttached) {
    gestureListenersAttached = true;
    window.addEventListener('pointerdown', handleGesture, { passive: true });
    window.addEventListener('keydown', handleGesture, { passive: true });
    window.addEventListener('touchstart', handleGesture, { passive: true });
  }
  return () => {
    gestureListenersAttached = false;
    window.removeEventListener('pointerdown', handleGesture);
    window.removeEventListener('keydown', handleGesture);
    window.removeEventListener('touchstart', handleGesture);
  };
}

interface ToneStep {
  freq: number;
  startOffsetSec: number;
  durationSec: number;
  type: OscillatorType;
  gainScale?: number;
}

const SOUND_PATTERNS: Record<NotificationSoundKind, ToneStep[]> = {
  // Crisp attention-getting double chime for standard QR parking alerts
  alert: [
    { freq: 880, startOffsetSec: 0, durationSec: 0.14, type: 'triangle', gainScale: 0.9 },
    { freq: 1174.66, startOffsetSec: 0.13, durationSec: 0.24, type: 'triangle', gainScale: 1 },
  ],
  // Distinct urgent triple pulse for emergency vehicle alerts
  emergency: [
    { freq: 783.99, startOffsetSec: 0, durationSec: 0.12, type: 'sawtooth', gainScale: 0.65 },
    { freq: 1046.5, startOffsetSec: 0.13, durationSec: 0.14, type: 'triangle', gainScale: 1 },
    { freq: 783.99, startOffsetSec: 0.3, durationSec: 0.12, type: 'sawtooth', gainScale: 0.65 },
    { freq: 1046.5, startOffsetSec: 0.43, durationSec: 0.28, type: 'triangle', gainScale: 1 },
  ],
  // Warm, pleasant two-note chat ping for new messages
  message: [
    { freq: 659.25, startOffsetSec: 0, durationSec: 0.11, type: 'sine', gainScale: 0.85 },
    { freq: 987.77, startOffsetSec: 0.1, durationSec: 0.22, type: 'sine', gainScale: 1 },
  ],
};

export async function playNotificationSound(
  kind: NotificationSoundKind,
  volumeOverride?: number
): Promise<boolean> {
  if (!isSoundEnabledStored() && volumeOverride === undefined) {
    return false;
  }
  const ctx = getAudioContext();
  if (!ctx) return false;

  try {
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    if (ctx.state !== 'running') {
      return false;
    }
    unlocked = true;

    const baseVol = volumeOverride ?? getSoundVolumeStored();
    const masterVolume = Math.min(Math.max(baseVol, 0), 1) * 0.32;
    if (masterVolume <= 0) return true;

    const now = ctx.currentTime + 0.01;
    const steps = SOUND_PATTERNS[kind];

    for (const step of steps) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = step.type;
      osc.frequency.setValueAtTime(step.freq, now + step.startOffsetSec);

      const peak = masterVolume * (step.gainScale ?? 1);
      const t0 = now + step.startOffsetSec;
      const tEnd = t0 + step.durationSec;

      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(Math.max(peak, 0.001), t0 + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(tEnd + 0.02);
    }

    return true;
  } catch {
    return false;
  }
}
