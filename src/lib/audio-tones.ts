// Web Audio API Ringtone & Audio Tone Synthesizer
// Provides realistic calling feedback without external media dependencies

class AudioToneService {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private currentInterval: any = null;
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

  // Play incoming ringtone (pleasant ascending melodic chime sequence)
  startIncomingRingtone() {
    this.stop();
    this.isRinging = true;
    try {
      const { ctx, masterGain } = this.getContext();
      masterGain.gain.setValueAtTime(1, ctx.currentTime);

      const playMelody = () => {
        if (!this.isRinging || !this.ctx || this.ctx.state === 'closed') return;
        const notes = [
          { f: 523.25, d: 0.18 }, // C5
          { f: 659.25, d: 0.18 }, // E5
          { f: 783.99, d: 0.18 }, // G5
          { f: 1046.50, d: 0.35 }, // C6
          { f: 783.99, d: 0.18 }, // G5
          { f: 1046.50, d: 0.45 }, // C6
        ];

        let timeOffset = ctx.currentTime;

        notes.forEach((note) => {
          if (!this.isRinging) return;
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();

          osc.type = 'sine';
          osc.frequency.setValueAtTime(note.f, timeOffset);

          gain.gain.setValueAtTime(0.001, timeOffset);
          gain.gain.exponentialRampToValueAtTime(0.2, timeOffset + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.001, timeOffset + note.d);

          osc.connect(gain);
          gain.connect(masterGain);

          osc.start(timeOffset);
          osc.stop(timeOffset + note.d);
          osc.onended = () => {
            this.activeOscillators = this.activeOscillators.filter((o) => o !== osc);
            try { osc.disconnect(); gain.disconnect(); } catch {}
          };
          this.activeOscillators.push(osc);

          timeOffset += note.d + 0.05;
        });
      };

      playMelody();
      this.currentInterval = setInterval(playMelody, 2800);
    } catch (e) {
      console.warn('Unable to play incoming ringtone:', e);
    }
  }

  // Call connected affirmative sound
  playConnectedSound() {
    this.stop();
    try {
      const { ctx, masterGain } = this.getContext();
      masterGain.gain.setValueAtTime(1, ctx.currentTime);
      const now = ctx.currentTime;

      [
        { f: 587.33, t: 0 },    // D5
        { f: 880.00, t: 0.12 },  // A5
      ].forEach((n) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(n.f, now + n.t);
        gain.gain.setValueAtTime(0.15, now + n.t);
        gain.gain.exponentialRampToValueAtTime(0.001, now + n.t + 0.2);
        osc.connect(gain);
        gain.connect(masterGain);
        osc.start(now + n.t);
        osc.stop(now + n.t + 0.2);
      });
    } catch (e) {
      // ignore
    }
  }

  // Play gentle message notification chime
  playMessageNotificationSound() {
    try {
      const isEnabled = localStorage.getItem('liveconnect_perm_msg_sound') !== 'false';
      if (!isEnabled) return;

      const { ctx, masterGain } = this.getContext();
      masterGain.gain.setValueAtTime(1, ctx.currentTime);
      const now = ctx.currentTime;

      [
        { f: 880.00, t: 0 },    // A5
        { f: 1174.66, t: 0.08 }, // D6
      ].forEach((n) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(n.f, now + n.t);
        gain.gain.setValueAtTime(0.08, now + n.t);
        gain.gain.exponentialRampToValueAtTime(0.001, now + n.t + 0.22);
        osc.connect(gain);
        gain.connect(masterGain);
        osc.start(now + n.t);
        osc.stop(now + n.t + 0.22);
      });
    } catch (e) {
      // ignore
    }
  }

  // Call ended / rejected sound
  playCallEndedSound() {
    this.stop();
    try {
      const { ctx, masterGain } = this.getContext();
      masterGain.gain.setValueAtTime(1, ctx.currentTime);
      const now = ctx.currentTime;

      [
        { f: 440, t: 0 },
        { f: 330, t: 0.15 },
        { f: 220, t: 0.3 },
      ].forEach((n) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(n.f, now + n.t);
        gain.gain.setValueAtTime(0.12, now + n.t);
        gain.gain.exponentialRampToValueAtTime(0.001, now + n.t + 0.15);
        osc.connect(gain);
        gain.connect(masterGain);
        osc.start(now + n.t);
        osc.stop(now + n.t + 0.15);
      });
    } catch (e) {
      // ignore
    }
  }

  stop() {
    this.isRinging = false;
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
      } catch (e) {}
    }
    this.activeOscillators.forEach((osc) => {
      try {
        osc.stop();
        osc.disconnect();
      } catch (e) {}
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
