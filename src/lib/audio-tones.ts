import { Capacitor, registerPlugin } from '@capacitor/core';

interface NativeNotificationsVibrationBridge {
  vibratePattern(options: { pattern: number[]; repeat?: number }): Promise<{ vibrated: boolean }>;
  stopVibration(): Promise<{ stopped: boolean }>;
}

const NativeVibrator = registerPlugin<NativeNotificationsVibrationBridge>('NativeNotifications');

export function isVibrationSettingEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  return localStorage.getItem('liveconnect_perm_vibration') !== 'false';
}

// Web Audio API Ringtone & Audio Tone Synthesizer + Hardware Vibration Coordinator
// Provides rich harmonic ringtones, unified notification chime, and synced vibration
class AudioToneService {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private currentInterval: any = null;
  private vibrationInterval: any = null;
  private activeOscillators: OscillatorNode[] = [];
  private isRinging: boolean = false;

  private getContext(): { ctx: AudioContext; masterGain: GainNode } {
    if (!this.ctx || this.ctx.state === 'closed') {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) {
        throw new Error('AudioContext is not supported in this browser.');
      }
      this.ctx = new AudioCtx();
      this.masterGain = null;
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (!this.masterGain) {
      this.masterGain = this.ctx.createGain();
      this.masterGain.connect(this.ctx.destination);
    }
    return { ctx: this.ctx, masterGain: this.masterGain };
  }

  private playHarmonicNote(
    ctx: AudioContext,
    destination: AudioNode,
    freq: number,
    startTime: number,
    duration: number,
    peakGain: number
  ) {
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const osc3 = ctx.createOscillator();

    const g1 = ctx.createGain();
    const g2 = ctx.createGain();
    const g3 = ctx.createGain();

    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(freq, startTime);

    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(freq * 2, startTime);

    osc3.type = 'sine';
    osc3.frequency.setValueAtTime(freq * 3, startTime);

    g1.gain.setValueAtTime(0.0008, startTime);
    g1.gain.exponentialRampToValueAtTime(peakGain * 0.72, startTime + 0.015);
    g1.gain.exponentialRampToValueAtTime(0.0008, startTime + duration);

    g2.gain.setValueAtTime(0.0008, startTime);
    g2.gain.exponentialRampToValueAtTime(peakGain * 0.22, startTime + 0.01);
    g2.gain.exponentialRampToValueAtTime(0.0008, startTime + duration * 0.65);

    g3.gain.setValueAtTime(0.0008, startTime);
    g3.gain.exponentialRampToValueAtTime(peakGain * 0.08, startTime + 0.008);
    g3.gain.exponentialRampToValueAtTime(0.0008, startTime + duration * 0.4);

    osc1.connect(g1);
    osc2.connect(g2);
    osc3.connect(g3);
    g1.connect(destination);
    g2.connect(destination);
    g3.connect(destination);

    osc1.start(startTime);
    osc2.start(startTime);
    osc3.start(startTime);

    osc1.stop(startTime + duration + 0.02);
    osc2.stop(startTime + duration + 0.02);
    osc3.stop(startTime + duration + 0.02);

    const track = (osc: OscillatorNode, gainNode: GainNode) => {
      this.activeOscillators.push(osc);
      osc.onended = () => {
        this.activeOscillators = this.activeOscillators.filter((o) => o !== osc);
        try {
          osc.disconnect();
          gainNode.disconnect();
        } catch {}
      };
    };

    track(osc1, g1);
    track(osc2, g2);
    track(osc3, g3);
  }

  public startCallVibration(): void {
    if (!isVibrationSettingEnabled()) return;
    this.stopVibration();

    if (Capacitor.isNativePlatform()) {
      NativeVibrator.vibratePattern({
        pattern: [0, 500, 300, 500, 1300],
        repeat: 0,
      }).catch(() => {});
      return;
    }

    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      const pulse = () => {
        try {
          navigator.vibrate([500, 260, 500]);
        } catch {}
      };
      pulse();
      this.vibrationInterval = setInterval(pulse, 2600);
    }
  }

  public triggerNotificationVibration(): void {
    if (!isVibrationSettingEnabled()) return;

    if (Capacitor.isNativePlatform()) {
      NativeVibrator.vibratePattern({
        pattern: [0, 120, 60, 120],
        repeat: -1,
      }).catch(() => {});
      return;
    }

    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate([120, 60, 120]);
      } catch {}
    }
  }

  public stopVibration(): void {
    if (this.vibrationInterval) {
      clearInterval(this.vibrationInterval);
      this.vibrationInterval = null;
    }
    if (Capacitor.isNativePlatform()) {
      NativeVibrator.stopVibration().catch(() => {});
    }
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate(0);
      } catch {}
    }
  }

  // Play outgoing ringback tone (standard 440Hz + 480Hz dual tone cadence)
  startRingbackTone() {
    this.stop();
    this.isRinging = true;
    try {
      const { ctx, masterGain } = this.getContext();
      masterGain.gain.setValueAtTime(1, ctx.currentTime);

      const playBurst = () => {
        if (!this.isRinging || !this.ctx || this.ctx.state === 'closed') return;
        const now = ctx.currentTime;

        const osc1 = ctx.createOscillator();
        const osc2 = ctx.createOscillator();
        const gainNode = ctx.createGain();

        osc1.type = 'sine';
        osc1.frequency.setValueAtTime(440, now);

        osc2.type = 'sine';
        osc2.frequency.setValueAtTime(480, now);

        gainNode.gain.setValueAtTime(0.001, now);
        gainNode.gain.exponentialRampToValueAtTime(0.12, now + 0.05);
        gainNode.gain.setValueAtTime(0.12, now + 1.8);
        gainNode.gain.exponentialRampToValueAtTime(0.001, now + 2.0);

        osc1.connect(gainNode);
        osc2.connect(gainNode);
        gainNode.connect(masterGain);

        osc1.start(now);
        osc2.start(now);
        osc1.stop(now + 2.0);
        osc2.stop(now + 2.0);

        osc1.onended = () => {
          this.activeOscillators = this.activeOscillators.filter((o) => o !== osc1);
          try { osc1.disconnect(); } catch {}
        };
        osc2.onended = () => {
          this.activeOscillators = this.activeOscillators.filter((o) => o !== osc2);
          try { osc2.disconnect(); gainNode.disconnect(); } catch {}
        };

        this.activeOscillators.push(osc1, osc2);
      };

      playBurst();
      this.currentInterval = setInterval(playBurst, 4000);
    } catch (e) {
      console.warn('Unable to play ringback tone:', e);
    }
  }

  // Signature Incoming Call Ringtone (rich harmonic marimba/bell melody + synced vibration)
  startIncomingRingtone(options?: { playAudio?: boolean }) {
    this.stop();
    this.isRinging = true;
    this.startCallVibration();

    const shouldPlayAudio = options?.playAudio !== false;
    if (!shouldPlayAudio) return;

    try {
      const { ctx, masterGain } = this.getContext();
      masterGain.gain.setValueAtTime(1, ctx.currentTime);

      const playMelody = () => {
        if (!this.isRinging || !this.ctx || this.ctx.state === 'closed') return;
        const base = ctx.currentTime;
        const notes = [
          { f: 523.25, offset: 0.00, dur: 0.28, amp: 0.22 }, // C5
          { f: 659.25, offset: 0.14, dur: 0.28, amp: 0.22 }, // E5
          { f: 783.99, offset: 0.28, dur: 0.32, amp: 0.25 }, // G5
          { f: 1046.50, offset: 0.44, dur: 0.55, amp: 0.28 }, // C6
          { f: 783.99, offset: 0.86, dur: 0.26, amp: 0.20 }, // G5
          { f: 880.00, offset: 1.02, dur: 0.26, amp: 0.22 }, // A5
          { f: 1046.50, offset: 1.18, dur: 0.72, amp: 0.28 }, // C6 resolve
        ];

        notes.forEach((note) => {
          if (!this.isRinging) return;
          this.playHarmonicNote(ctx, masterGain, note.f, base + note.offset, note.dur, note.amp);
        });
      };

      playMelody();
      this.currentInterval = setInterval(playMelody, 2600);
    } catch (e) {
      console.warn('Unable to play incoming ringtone:', e);
    }
  }

  // Call connected affirmative sound
  playConnectedSound() {
    this.stop();
    try {
      const { ctx, masterGain } = this.getContext();
      const trigger = () => {
        if (!this.masterGain || ctx.state === 'closed') return;
        this.masterGain.gain.setValueAtTime(1, ctx.currentTime);
        const now = ctx.currentTime;
        this.playHarmonicNote(ctx, this.masterGain, 587.33, now, 0.2, 0.16); // D5
        this.playHarmonicNote(ctx, this.masterGain, 880.0, now + 0.11, 0.26, 0.18); // A5
      };
      if (ctx.state === 'suspended') {
        ctx.resume().then(trigger).catch(() => {});
      } else {
        masterGain.gain.setValueAtTime(1, ctx.currentTime);
        trigger();
      }
    } catch {
      // ignore
    }
  }

  // Unified notification chime (Messages, Friend Requests / Add, and general alerts)
  playMessageNotificationSound(forcePreview = false) {
    try {
      const isEnabled = forcePreview || localStorage.getItem('liveconnect_perm_msg_sound') !== 'false';
      if (!isEnabled) return;

      const { ctx, masterGain } = this.getContext();
      const trigger = () => {
        if (!this.masterGain || ctx.state === 'closed') return;
        this.masterGain.gain.setValueAtTime(1, ctx.currentTime);
        const now = ctx.currentTime;
        this.playHarmonicNote(ctx, this.masterGain, 698.46, now, 0.22, 0.16); // F5
        this.playHarmonicNote(ctx, this.masterGain, 1046.5, now + 0.09, 0.4, 0.2); // C6
      };
      if (ctx.state === 'suspended') {
        ctx.resume().then(trigger).catch(() => {});
      } else {
        masterGain.gain.setValueAtTime(1, ctx.currentTime);
        trigger();
      }
    } catch {
      // ignore
    }
  }

  // Call ended / rejected sound
  playCallEndedSound() {
    this.stop();
    try {
      const { ctx, masterGain } = this.getContext();
      const trigger = () => {
        if (!this.masterGain || ctx.state === 'closed') return;
        this.masterGain.gain.setValueAtTime(1, ctx.currentTime);
        const now = ctx.currentTime;
        [
          { f: 440, t: 0 },
          { f: 330, t: 0.14 },
          { f: 220, t: 0.28 },
        ].forEach((n) => {
          if (!this.masterGain) return;
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(n.f, now + n.t);
          gain.gain.setValueAtTime(0.11, now + n.t);
          gain.gain.exponentialRampToValueAtTime(0.001, now + n.t + 0.15);
          osc.connect(gain);
          gain.connect(this.masterGain);
          osc.start(now + n.t);
          osc.stop(now + n.t + 0.15);
        });
      };
      if (ctx.state === 'suspended') {
        ctx.resume().then(trigger).catch(() => {});
      } else {
        masterGain.gain.setValueAtTime(1, ctx.currentTime);
        trigger();
      }
    } catch {
      // ignore
    }
  }

  stop() {
    this.isRinging = false;
    this.stopVibration();
    if (this.currentInterval) {
      clearInterval(this.currentInterval);
      this.currentInterval = null;
    }
    if (this.masterGain) {
      try {
        if (this.ctx && this.ctx.state !== 'closed') {
          this.masterGain.gain.setValueAtTime(0, this.ctx.currentTime);
        }
        this.masterGain.disconnect();
      } catch {}
    }
    this.activeOscillators.forEach((osc) => {
      try {
        osc.stop();
        osc.disconnect();
      } catch {}
    });
    this.activeOscillators = [];
    this.masterGain = null;
  }

  releaseForCall() {
    this.stop();
    if (this.ctx && this.ctx.state === 'running') {
      this.ctx.suspend().catch(() => {});
    }
  }
}

export const audioTones = new AudioToneService();
