const DEFAULT_SETTINGS = Object.freeze({ enabled: true, volume: 30 });

const SOUND_CUES = Object.freeze({
  answer: [
    { frequency: 523.25, offset: 0, duration: 0.13, strength: 0.8 },
    { frequency: 659.25, offset: 0.045, duration: 0.15, strength: 0.55 },
  ],
  again: [
    { frequency: 440, offset: 0, duration: 0.14, strength: 0.72 },
    { frequency: 523.25, offset: 0.05, duration: 0.15, strength: 0.5 },
  ],
  hard: [
    { frequency: 493.88, offset: 0, duration: 0.13, strength: 0.7 },
    { frequency: 587.33, offset: 0.045, duration: 0.15, strength: 0.52 },
  ],
  normal: [
    { frequency: 587.33, offset: 0, duration: 0.13, strength: 0.72 },
    { frequency: 659.25, offset: 0.045, duration: 0.16, strength: 0.55 },
  ],
  easy: [
    { frequency: 659.25, offset: 0, duration: 0.13, strength: 0.72 },
    { frequency: 783.99, offset: 0.05, duration: 0.17, strength: 0.58 },
  ],
  preview: [
    { frequency: 587.33, offset: 0, duration: 0.14, strength: 0.72 },
    { frequency: 739.99, offset: 0.055, duration: 0.18, strength: 0.55 },
  ],
  complete: [
    { frequency: 523.25, offset: 0, duration: 0.2, strength: 0.58 },
    { frequency: 659.25, offset: 0.085, duration: 0.22, strength: 0.62 },
    { frequency: 783.99, offset: 0.17, duration: 0.28, strength: 0.68 },
  ],
});

let settings = { ...DEFAULT_SETTINGS };
let audioContext;
let lastPlayStartedAt = 0;
const activeVoices = new Set();

function normalizeVolume(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(100, Math.max(0, number)) : 30;
}

export function configureSound(nextSettings = {}) {
  settings = {
    enabled:
      typeof nextSettings.enabled === "boolean"
        ? nextSettings.enabled
        : settings.enabled,
    volume:
      nextSettings.volume === undefined
        ? settings.volume
        : normalizeVolume(nextSettings.volume),
  };
}

function getAudioContext() {
  const AudioContextClass = globalThis.AudioContext ?? globalThis.webkitAudioContext;
  if (!AudioContextClass) {
    return null;
  }
  audioContext ??= new AudioContextClass();
  return audioContext;
}

function softenActiveVoices(context) {
  const now = context.currentTime;
  for (const voice of activeVoices) {
    try {
      voice.gain.gain.cancelScheduledValues(now);
      voice.gain.gain.setValueAtTime(Math.max(0.0001, voice.gain.gain.value), now);
      voice.gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.025);
      voice.oscillator.stop(now + 0.035);
    } catch {
      // すでに再生を終えた音はそのまま片付けます。
    }
  }
}

function scheduleTone(context, note, startTime, baseGain) {
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  const voice = { oscillator, gain };
  const peak = Math.max(0.0001, baseGain * note.strength);
  const endTime = startTime + note.duration;

  oscillator.type = "sine";
  oscillator.frequency.setValueAtTime(note.frequency, startTime);
  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.exponentialRampToValueAtTime(peak, startTime + 0.018);
  gain.gain.exponentialRampToValueAtTime(0.0001, endTime);
  oscillator.connect(gain);
  gain.connect(context.destination);
  oscillator.addEventListener("ended", () => activeVoices.delete(voice), { once: true });
  activeVoices.add(voice);
  oscillator.start(startTime);
  oscillator.stop(endTime + 0.03);
}

// 再生できない環境でも例外を外へ出さず、学習操作を止めません。
export async function playUiSound(kind) {
  if (!settings.enabled || settings.volume <= 0 || !SOUND_CUES[kind]) {
    return false;
  }

  try {
    const nowInMilliseconds = globalThis.performance?.now?.() ?? Date.now();
    if (nowInMilliseconds - lastPlayStartedAt < 35) {
      return false;
    }
    lastPlayStartedAt = nowInMilliseconds;

    const context = getAudioContext();
    if (!context) {
      return false;
    }
    if (context.state !== "running") {
      await context.resume();
    }

    softenActiveVoices(context);
    const startTime = context.currentTime + 0.008;
    const baseGain = (settings.volume / 100) * 0.12;
    for (const note of SOUND_CUES[kind]) {
      scheduleTone(context, note, startTime + note.offset, baseGain);
    }
    return true;
  } catch {
    return false;
  }
}
