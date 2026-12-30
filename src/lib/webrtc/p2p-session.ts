import {
  collection,
  doc,
  query,
  where,
  onSnapshot,
  setDoc,
  updateDoc,
  serverTimestamp,
} from 'firebase/firestore';
import {
  db,
  auth,
  FIREBASE_CONSTRAINTS,
  isFirebaseSessionActive,
  sanitizeOptionalStr,
} from '@/src/lib/firebase/client';
import { generateUUID } from '@/src/lib/utils';
import { getAuthHeaders } from '@/src/lib/authHeader';

export interface WebRTCSessionCallbacks {
  onConnected?: () => void;
  onReconnecting?: () => void;
  onDisconnected?: () => void;
  onRemoteTrack?: (track: MediaStreamTrack, stream: MediaStream) => void;
  onRemoteAudioLevel?: (level: number) => void;
  onError?: (error: Error) => void;
  onNetworkQualityChange?: (quality: 'excellent' | 'good' | 'poor', stats: { packetLoss: number; jitter: number; rtt: number }) => void;
}

export interface SignalingPayload {
  callId: string;
  senderId: string;
  targetId: string;
  senderDeviceId?: string;
  targetDeviceId?: string;
  type: 'offer' | 'answer' | 'candidate' | 'hangup' | 'ice-restart';
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

const GLOBAL_DEFAULT_ICE_SERVERS: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun3.l.google.com:19302' },
    { urls: 'stun:stun4.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
    { urls: 'stun:stun.services.mozilla.com' },
    { urls: 'stun:free.expressturn.com:3478' },
    {
      urls: [
        'turn:free.expressturn.com:3478',
        'turn:free.expressturn.com:3478?transport=tcp',
      ],
      username: '000000002104365271',
      credential: 'Jm1+P1ebN0sYSg6A3DHDSfciAys',
    },
    {
      urls: [
        'turn:openrelay.metered.ca:80',
        'turn:openrelay.metered.ca:443',
        'turn:openrelay.metered.ca:443?transport=tcp',
        'turns:openrelay.metered.ca:443?transport=tcp',
      ],
      username: 'openrelay',
      credential: 'openrelay',
    },
  ],
  iceCandidatePoolSize: 4,
  bundlePolicy: 'max-bundle',
  rtcpMuxPolicy: 'require',
};

let cachedIceConfiguration: RTCConfiguration = GLOBAL_DEFAULT_ICE_SERVERS;
let lastIceFetchAt = 0;
let iceFetchPromise: Promise<void> | null = null;

export async function refreshIceConfiguration(): Promise<void> {
  const now = Date.now();
  if (now - lastIceFetchAt < 5 * 60 * 1000) return;
  if (iceFetchPromise) return iceFetchPromise;

  iceFetchPromise = (async () => {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1200);
      const res = await fetch('/api/webrtc/ice-servers', { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) return;

      const data = await res.json();
      if (Array.isArray(data?.iceServers) && data.iceServers.length > 0) {
        const merged: RTCIceServer[] = [...data.iceServers];
        const hasExpressTurn = merged.some((s) =>
          (Array.isArray(s.urls) ? s.urls : [s.urls]).some(
            (u) => typeof u === 'string' && u.includes('expressturn') && u.startsWith('turn')
          )
        );
        if (!hasExpressTurn) {
          const fallbackExpress = GLOBAL_DEFAULT_ICE_SERVERS.iceServers?.filter((s) =>
            (Array.isArray(s.urls) ? s.urls : [s.urls]).some(
              (u) => typeof u === 'string' && u.includes('expressturn')
            )
          );
          if (fallbackExpress?.length) {
            merged.push(...fallbackExpress);
          }
        }

        cachedIceConfiguration = {
          iceServers: merged,
          iceCandidatePoolSize: data.iceCandidatePoolSize ?? GLOBAL_DEFAULT_ICE_SERVERS.iceCandidatePoolSize,
          bundlePolicy: data.bundlePolicy ?? GLOBAL_DEFAULT_ICE_SERVERS.bundlePolicy,
          rtcpMuxPolicy: data.rtcpMuxPolicy ?? GLOBAL_DEFAULT_ICE_SERVERS.rtcpMuxPolicy,
        };
        lastIceFetchAt = Date.now();
      }
    } catch {
      // Fallback silently to GLOBAL_DEFAULT_ICE_SERVERS
    } finally {
      iceFetchPromise = null;
    }
  })();

  return iceFetchPromise;
}

function serializeSdpWithinLimit(sdp: RTCSessionDescriptionInit, maxJsonLen: number): string | null {
  const type = sdp.type;
  let sdpBody = sdp.sdp || '';
  if (!type || !sdpBody) return null;

  let json = JSON.stringify({ type, sdp: sdpBody });
  if (json.length <= maxJsonLen) return json;

  // Strip embedded a=candidate lines first since ICE candidates are trickled separately
  const withoutCandidates = sdpBody
    .split(/\r?\n/)
    .filter((line) => !line.startsWith('a=candidate:'))
    .join('\r\n');
  json = JSON.stringify({ type, sdp: withoutCandidates });
  if (json.length <= maxJsonLen) return json;

  // If still oversized, drop verbose optional extmap-allow-mixed / rtcp-fb duplicates
  const compactLines = withoutCandidates.split(/\r?\n/).filter((line) => {
    if (line.startsWith('a=rtcp-fb:') && line.includes('goog-remb')) return false;
    return true;
  });
  json = JSON.stringify({ type, sdp: compactLines.join('\r\n') });
  if (json.length <= maxJsonLen) return json;

  return null;
}

function enhanceMediaSDP(sdpText?: string): string {
  if (!sdpText) return '';
  let sdp = sdpText;

  try {
    const opusMatch = sdp.match(/a=rtpmap:(\d+)\s+opus\/48000\/2/i);
    if (opusMatch) {
      const pt = opusMatch[1];

      sdp = sdp.replace(/m=audio\s+(\d+)\s+([A-Z/]+)\s+(.+)/i, (_m, port, proto, pts) => {
        const ptList = pts.trim().split(/\s+/);
        const filtered = ptList.filter((p: string) => p !== pt);
        return `m=audio ${port} ${proto} ${pt} ${filtered.join(' ')}`;
      });

      const fmtpRegex = new RegExp(`a=fmtp:${pt}\\s+([^\r\n]+)`, 'i');
      if (fmtpRegex.test(sdp)) {
        sdp = sdp.replace(fmtpRegex, (_match, existing) => {
          const map = new Map<string, string>();
          existing.split(';').forEach((p: string) => {
            const trimmed = p.trim();
            if (!trimmed) return;
            const eqIdx = trimmed.indexOf('=');
            if (eqIdx !== -1) {
              map.set(trimmed.substring(0, eqIdx).trim(), trimmed.substring(eqIdx + 1).trim());
            } else {
              map.set(trimmed, '');
            }
          });
          map.set('minptime', '10');
          map.set('ptime', '20');
          map.set('useinbandfec', '1');
          map.set('maxaveragebitrate', '64000');
          map.set('stereo', '0');
          map.set('sprop-stereo', '0');
          map.set('cbr', '0');
          map.set('maxplaybackrate', '48000');
          map.set('sprop-maxcapturerate', '48000');
          // Disable DTX so quiet speech on Android microphones is never dropped
          map.set('usedtx', '0');

          const formatted = Array.from(map.entries())
            .map(([k, v]) => (v ? `${k}=${v}` : k))
            .join(';');
          return `a=fmtp:${pt} ${formatted}`;
        });
      } else {
        const hdParams = 'minptime=10;ptime=20;useinbandfec=1;maxaveragebitrate=64000;stereo=0;sprop-stereo=0;cbr=0;maxplaybackrate=48000;sprop-maxcapturerate=48000;usedtx=0';
        sdp = sdp.replace(
          new RegExp(`(a=rtpmap:${pt}\\s+opus\\/48000\\/2\r?\n)`, 'i'),
          `$1a=fmtp:${pt} ${hdParams}\r\n`
        );
      }
    }

    // Safely apply a single video bandwidth cap strictly inside the video section
    const lines = sdp.split(/\r?\n/);
    let inVideo = false;
    let videoHasBandwidth = false;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith('m=video')) {
        inVideo = true;
        videoHasBandwidth = false;
      } else if (lines[i].startsWith('m=')) {
        inVideo = false;
      } else if (inVideo && lines[i].startsWith('b=AS:')) {
        videoHasBandwidth = true;
      }
    }
    if (!videoHasBandwidth) {
      inVideo = false;
      const out: string[] = [];
      let inserted = false;
      for (let i = 0; i < lines.length; i++) {
        out.push(lines[i]);
        if (lines[i].startsWith('m=video')) {
          inVideo = true;
        } else if (inVideo && !inserted && lines[i].startsWith('c=IN')) {
          out.push('b=AS:2500');
          inserted = true;
        } else if (lines[i].startsWith('m=') && inVideo) {
          inVideo = false;
        }
      }
      sdp = out.join('\r\n');
    }
  } catch (err) {
    console.warn('SDP enhancement notice:', err);
  }

  return sdp;
}

export class WebRTCP2PSession {
  public pc: RTCPeerConnection | null = null;
  public localStream: MediaStream | null = null;
  public remoteStream: MediaStream = new MediaStream();
  private callbacks: WebRTCSessionCallbacks;
  private callId: string;
  private currentUserId: string;
  private targetUserId: string;
  private isCaller: boolean;
  private isVideo: boolean = false;
  private pollInterval: any = null;
  private statsInterval: any = null;
  private audioLevelInterval: any = null;
  private offerRetryInterval: any = null;
  private offerRetryCount: number = 0;
  private lastOfferSendSucceeded: boolean = false;
  private lastProcessedOfferSdp: string | null = null;
  private lastProcessedAnswerSdp: string | null = null;
  private isClosed: boolean = false;
  private isRestartingIce: boolean = false;
  private lastNetworkQuality: 'excellent' | 'good' | 'poor' = 'excellent';
  private processedSignalIds = new Set<string>();
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private broadcastChannel: BroadcastChannel | null = null;
  private currentDeviceId?: string;
  private targetDeviceId?: string;
  private firestoreUnsubs: (() => void)[] = [];
  private onlineHandler: (() => void) | null = null;
  private deviceChangeHandler: (() => void) | null = null;
  private signalingMode: 'firestore' | 'api';

  private prevPacketsLost: number = 0;
  private prevPacketsReceived: number = 0;

  constructor(
    callId: string,
    currentUserId: string,
    targetUserId: string,
    isCaller: boolean,
    callbacks: WebRTCSessionCallbacks = {},
    currentDeviceId?: string,
    targetDeviceId?: string,
    signalingMode?: 'firestore' | 'api'
  ) {
    this.callId = callId;
    this.currentUserId = currentUserId;
    this.targetUserId = targetUserId;
    this.isCaller = isCaller;
    this.callbacks = callbacks;
    this.currentDeviceId = currentDeviceId;
    this.targetDeviceId = targetDeviceId;
    this.signalingMode = signalingMode || (isFirebaseSessionActive(currentUserId) ? 'firestore' : 'api');
  }

  private get callerId(): string {
    return this.isCaller ? this.currentUserId : this.targetUserId;
  }

  private get calleeId(): string {
    return this.isCaller ? this.targetUserId : this.currentUserId;
  }

  public async start(localStream: MediaStream, isVideo: boolean): Promise<void> {
    this.localStream = localStream;
    this.isVideo = isVideo;
    this.isClosed = false;

    await Promise.race([
      refreshIceConfiguration(),
      new Promise<void>((resolve) => setTimeout(resolve, 1200)),
    ]);

    this.initPeerConnection();
    this.startSignalingPolling();
    this.setupNetworkListeners();

    if (this.isCaller) {
      await this.createAndSendOffer(false);
      this.startOfferRetry();
    }
  }

  private startOfferRetry() {
    if (this.offerRetryInterval) clearInterval(this.offerRetryInterval);
    this.offerRetryCount = 0;
    this.offerRetryInterval = setInterval(() => {
      if (this.isClosed || !this.pc) {
        clearInterval(this.offerRetryInterval);
        return;
      }
      if (this.pc.signalingState !== 'have-local-offer' || this.pc.connectionState === 'connected') {
        clearInterval(this.offerRetryInterval);
        return;
      }
      this.offerRetryCount++;
      if (this.offerRetryCount > 5) {
        clearInterval(this.offerRetryInterval);
        return;
      }
      // Only re-send over Firestore if the previous offer write failed; otherwise keep BroadcastChannel/REST warm
      if (this.pc.localDescription && !this.lastOfferSendSucceeded) {
        this.sendSignal({
          callId: this.callId,
          senderId: this.currentUserId,
          targetId: this.targetUserId,
          type: 'offer',
          sdp: this.pc.localDescription,
        });
      }
    }, 2500);
  }

  private initPeerConnection() {
    if (this.pc) {
      try {
        this.pc.close();
      } catch {}
    }

    this.pc = new RTCPeerConnection(cachedIceConfiguration);

    if (this.localStream) {
      this.localStream.getTracks().forEach((track) => {
        if (this.pc && this.localStream) {
          const sender = this.pc.addTrack(track, this.localStream);
          if (track.kind === 'audio') {
            try {
              const params = sender.getParameters();
              if (params && params.encodings && params.encodings.length > 0) {
                params.encodings[0].maxBitrate = 96000;
                params.encodings[0].priority = 'high';
                params.encodings[0].networkPriority = 'high';
                sender.setParameters(params).catch(() => {});
              }
            } catch {}
          } else if (track.kind === 'video') {
            try {
              const params = sender.getParameters();
              if (params && params.encodings && params.encodings.length > 0) {
                params.encodings[0].maxBitrate = 3500000;
                params.encodings[0].priority = 'medium';
                params.encodings[0].networkPriority = 'medium';
                params.encodings[0].scaleResolutionDownBy = 1;
                params.degradationPreference = 'balanced';
                sender.setParameters(params).catch(() => {});
              }
            } catch {}
          }
        }
      });
    }

    this.pc.ontrack = (event) => {
      if (event.track && this.localStream?.getTracks().some((lt) => lt.id === event.track.id)) {
        return;
      }

      if (event.streams && event.streams[0]) {
        event.streams[0].getTracks().forEach((t) => {
          if (this.localStream?.getTracks().some((lt) => lt.id === t.id)) {
            return;
          }
          if (!this.remoteStream.getTracks().some((existing) => existing.id === t.id)) {
            this.remoteStream.addTrack(t);
          }
        });
      }
      if (event.track) {
        if (!this.remoteStream.getTracks().some((existing) => existing.id === event.track.id)) {
          this.remoteStream.addTrack(event.track);
        }
        this.callbacks.onRemoteTrack?.(event.track, this.remoteStream);
      }
    };

    this.pc.onconnectionstatechange = () => {
      if (!this.pc) return;
      const state = this.pc.connectionState;
      if (state === 'connected') {
        if (this.offerRetryInterval) {
          clearInterval(this.offerRetryInterval);
          this.offerRetryInterval = null;
        }
        this.callbacks.onConnected?.();
      } else if (state === 'disconnected') {
        this.callbacks.onReconnecting?.();
        this.handleNetworkDisconnection();
      } else if (state === 'failed') {
        this.handleNetworkDisconnection();
        this.callbacks.onDisconnected?.();
      }
    };

    this.pc.oniceconnectionstatechange = () => {
      if (!this.pc) return;
      const iceState = this.pc.iceConnectionState;
      if (iceState === 'connected' || iceState === 'completed') {
        if (this.offerRetryInterval) {
          clearInterval(this.offerRetryInterval);
          this.offerRetryInterval = null;
        }
        this.callbacks.onConnected?.();
      } else if (iceState === 'disconnected') {
        this.callbacks.onReconnecting?.();
        this.handleNetworkDisconnection();
      } else if (iceState === 'failed') {
        this.handleNetworkDisconnection();
      }
    };

    this.pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.sendSignal({
          callId: this.callId,
          senderId: this.currentUserId,
          targetId: this.targetUserId,
          type: 'candidate',
          candidate: event.candidate.toJSON(),
        });
      }
    };

    this.startNetworkQualityMonitoring();
  }

  private async setLocalDescriptionSafely(rawDesc: RTCSessionDescriptionInit): Promise<RTCSessionDescriptionInit> {
    if (!this.pc) throw new Error('PeerConnection not initialized');
    const enhancedSdp = enhanceMediaSDP(rawDesc.sdp);
    if (enhancedSdp && enhancedSdp !== rawDesc.sdp) {
      try {
        const enhanced = new RTCSessionDescription({ type: rawDesc.type, sdp: enhancedSdp });
        await this.pc.setLocalDescription(enhanced);
        return this.pc.localDescription || enhanced;
      } catch (err) {
        console.warn('Enhanced SDP rejected, falling back to raw SDP:', err);
      }
    }
    const raw = new RTCSessionDescription({ type: rawDesc.type, sdp: rawDesc.sdp });
    await this.pc.setLocalDescription(raw);
    return this.pc.localDescription || raw;
  }

  private async createAndSendOffer(isIceRestart: boolean = false) {
    if (!this.pc) return;
    try {
      const offer = await this.pc.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: this.isVideo,
        iceRestart: isIceRestart,
      });

      const applied = await this.setLocalDescriptionSafely(offer);
      this.lastOfferSendSucceeded = false;
      const sentOk = await this.sendSignal({
        callId: this.callId,
        senderId: this.currentUserId,
        targetId: this.targetUserId,
        type: isIceRestart ? 'ice-restart' : 'offer',
        sdp: applied,
      });
      this.lastOfferSendSucceeded = sentOk;
    } catch (err: any) {
      console.warn('Failed to create/send WebRTC offer:', err.message);
      this.callbacks.onError?.(err);
    }
  }

  private startNetworkQualityMonitoring() {
    if (this.statsInterval) {
      clearInterval(this.statsInterval);
    }

    if (this.audioLevelInterval) {
      clearInterval(this.audioLevelInterval);
    }

    // Safe WebRTC stats-based voice activity meter (avoids AudioContext hijacking on Android WebView)
    this.audioLevelInterval = setInterval(async () => {
      if (!this.pc || this.isClosed || !this.callbacks.onRemoteAudioLevel) return;
      try {
        const stats = await this.pc.getStats();
        let maxLevel = 0;
        stats.forEach((report) => {
          if (report.type === 'inbound-rtp' && report.kind === 'audio') {
            const rawLevel = typeof report.audioLevel === 'number' ? report.audioLevel : 0;
            if (rawLevel > maxLevel) maxLevel = rawLevel;
          }
        });
        this.callbacks.onRemoteAudioLevel(Math.min(100, Math.round(maxLevel * 140)));
      } catch {}
    }, 180);

    this.statsInterval = setInterval(async () => {
      if (!this.pc || this.isClosed || this.pc.connectionState !== 'connected') return;

      try {
        const stats = await this.pc.getStats();
        let currentPacketLossRate = 0;
        let currentJitter = 0;
        let currentRtt = 0;

        stats.forEach((report) => {
          if (report.type === 'inbound-rtp' && report.kind === 'audio') {
            const packetsLost = report.packetsLost || 0;
            const packetsReceived = report.packetsReceived || 0;

            const deltaLost = Math.max(0, packetsLost - this.prevPacketsLost);
            const deltaReceived = Math.max(0, packetsReceived - this.prevPacketsReceived);
            const totalPackets = deltaLost + deltaReceived;

            if (totalPackets > 0) {
              currentPacketLossRate = (deltaLost / totalPackets) * 100;
            }

            this.prevPacketsLost = packetsLost;
            this.prevPacketsReceived = packetsReceived;
            currentJitter = (report.jitter || 0) * 1000;
          }

          if (report.type === 'candidate-pair' && report.state === 'succeeded') {
            if (typeof report.currentRoundTripTime === 'number') {
              currentRtt = report.currentRoundTripTime * 1000;
            }
          }
        });

        let quality: 'excellent' | 'good' | 'poor' = 'excellent';
        if (currentPacketLossRate > 5 || currentRtt > 300 || currentJitter > 60) {
          quality = 'poor';
        } else if (currentPacketLossRate > 2 || currentRtt > 150 || currentJitter > 30) {
          quality = 'good';
        }

        if (quality !== this.lastNetworkQuality) {
          this.lastNetworkQuality = quality;
          this.adaptMediaToNetwork(quality);
          this.callbacks.onNetworkQualityChange?.(quality, {
            packetLoss: currentPacketLossRate,
            jitter: currentJitter,
            rtt: currentRtt,
          });
        }
      } catch {}
    }, 2000);
  }

  private adaptMediaToNetwork(quality: 'excellent' | 'good' | 'poor') {
    if (!this.pc) return;

    this.pc.getSenders().forEach((sender) => {
      if (!sender.track) return;

      try {
        const params = sender.getParameters();
        if (!params.encodings || params.encodings.length === 0) {
          params.encodings = [{}];
        }

        if (sender.track.kind === 'audio') {
          params.encodings[0].priority = 'high';
          params.encodings[0].networkPriority = 'high';

          if (quality === 'poor') {
            params.encodings[0].maxBitrate = 48000;
          } else {
            params.encodings[0].maxBitrate = 96000;
          }
          sender.setParameters(params).catch(() => {});
        } else if (sender.track.kind === 'video') {
          if (quality === 'poor') {
            params.encodings[0].maxBitrate = 400000;
            params.encodings[0].priority = 'low';
            params.encodings[0].networkPriority = 'low';
            params.encodings[0].scaleResolutionDownBy = 1.5;
          } else if (quality === 'good') {
            params.encodings[0].maxBitrate = 1500000;
            params.encodings[0].priority = 'medium';
            params.encodings[0].networkPriority = 'medium';
            params.encodings[0].scaleResolutionDownBy = 1;
          } else {
            params.encodings[0].maxBitrate = 3500000;
            params.encodings[0].priority = 'medium';
            params.encodings[0].networkPriority = 'medium';
            params.encodings[0].scaleResolutionDownBy = 1;
          }
          sender.setParameters(params).catch(() => {});
        }
      } catch {}
    });
  }

  private handleNetworkDisconnection() {
    if (this.isClosed || this.isRestartingIce) return;

    this.isRestartingIce = true;
    setTimeout(async () => {
      if (this.isClosed || !this.pc) {
        this.isRestartingIce = false;
        return;
      }

      const state = this.pc.iceConnectionState;
      if (state === 'disconnected' || state === 'failed') {
        try {
          if (this.isCaller) {
            await this.createAndSendOffer(true);
          }
        } catch (e) {
          console.warn('ICE restart trigger notice:', e);
        }
      }
      this.isRestartingIce = false;
    }, 1500);
  }

  private setupNetworkListeners() {
    if (typeof window !== 'undefined') {
      this.onlineHandler = () => {
        if (!this.isClosed && this.pc && this.pc.iceConnectionState !== 'connected') {
          this.handleNetworkDisconnection();
        }
      };

      window.addEventListener('online', this.onlineHandler);

      if (navigator.mediaDevices && typeof navigator.mediaDevices.addEventListener === 'function') {
        this.deviceChangeHandler = () => {
          if (this.localStream && !this.isClosed) {
            const audioTrack = this.localStream.getAudioTracks()[0];
            if (audioTrack && audioTrack.readyState === 'ended') {
              navigator.mediaDevices
                .getUserMedia({
                  audio: {
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true,
                  },
                })
                .then((newStream) => {
                  const newTrack = newStream.getAudioTracks()[0];
                  if (newTrack && this.pc && !this.isClosed) {
                    const audioSender = this.pc.getSenders().find((s) => s.track && s.track.kind === 'audio');
                    if (audioSender) {
                      audioSender.replaceTrack(newTrack).catch(() => {});
                    }
                  }
                })
                .catch(() => {});
            }
          }
        };
        navigator.mediaDevices.addEventListener('devicechange', this.deviceChangeHandler);
      }
    }
  }

  private async sendSignal(signal: SignalingPayload): Promise<boolean> {
    try {
      const payload: SignalingPayload = {
        ...signal,
        senderDeviceId: this.currentDeviceId,
        targetDeviceId: this.targetDeviceId,
      };

      if (typeof window !== 'undefined' && (window as any).BroadcastChannel) {
        try {
          const bc = new BroadcastChannel(`liveconnect_p2p_signals_${this.callId}`);
          bc.postMessage(payload);
          bc.close();
        } catch {}
      }

      if (this.signalingMode === 'firestore' && isFirebaseSessionActive(this.currentUserId)) {
        if ((signal.type === 'offer' || signal.type === 'ice-restart') && signal.sdp && this.isCaller) {
          const offerStr = serializeSdpWithinLimit(signal.sdp, FIREBASE_CONSTRAINTS.MAX_SDP_LEN);
          if (!offerStr) {
            console.warn('WebRTC offer SDP exceeds Firestore limit');
            this.callbacks.onError?.(new Error('Could not send call offer (SDP too large).'));
            return false;
          }

          try {
            await updateDoc(doc(db, 'calls', this.callId), {
              offerSdp: offerStr,
              updatedAt: serverTimestamp(),
            });
            return true;
          } catch (err: any) {
            console.warn('Failed to write offerSdp to Firestore:', err?.message || err);
            return false;
          }
        } else if (signal.type === 'answer' && signal.sdp && !this.isCaller) {
          const answerStr = serializeSdpWithinLimit(signal.sdp, FIREBASE_CONSTRAINTS.MAX_SDP_LEN);
          if (!answerStr) {
            console.warn('WebRTC answer SDP exceeds Firestore limit');
            this.callbacks.onError?.(new Error('Could not send call answer (SDP too large).'));
            return false;
          }

          try {
            await updateDoc(doc(db, 'calls', this.callId), {
              status: 'connected',
              answerSdp: answerStr,
              updatedAt: serverTimestamp(),
            });
            return true;
          } catch (err: any) {
            console.warn('Failed to write answerSdp to Firestore:', err?.message || err);
            return false;
          }
        } else if (signal.type === 'candidate' && signal.candidate) {
          const candId = `cand_${generateUUID().replace(/-/g, '').slice(0, 20)}`;
          const candStr = JSON.stringify(signal.candidate);
          if (candStr.length > FIREBASE_CONSTRAINTS.MAX_CANDIDATE_LEN) {
            return false;
          }
          try {
            await setDoc(doc(db, 'calls', this.callId, 'ice_candidates', candId), {
              id: candId,
              callId: this.callId,
              callerId: this.callerId,
              calleeId: this.calleeId,
              senderId: this.currentUserId,
              sdpMid: sanitizeOptionalStr(signal.candidate.sdpMid, 64),
              sdpMLineIndex:
                typeof signal.candidate.sdpMLineIndex === 'number'
                  ? Math.trunc(signal.candidate.sdpMLineIndex)
                  : null,
              candidate: candStr,
              createdAt: serverTimestamp(),
            });
            return true;
          } catch (err: any) {
            console.warn('Failed to write ICE candidate to Firestore:', err?.message || err);
            return false;
          }
        }
        return true;
      }

      const authHeaders = await getAuthHeaders().catch(() => ({}));
      const res = await fetch('/api/calls/signal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify(payload),
      }).catch(() => null);
      return Boolean(res && res.ok);
    } catch {
      return false;
    }
  }

  public async handleIncomingSignal(signal: SignalingPayload) {
    if (signal.callId !== this.callId) return;

    if (signal.senderDeviceId && this.currentDeviceId && signal.senderDeviceId === this.currentDeviceId) {
      return;
    }
    if (!signal.senderDeviceId && signal.senderId === this.currentUserId && !this.targetDeviceId) {
      return;
    }

    if (signal.type === 'hangup') {
      this.callbacks.onDisconnected?.();
      return;
    }

    if (!this.pc || this.isClosed) return;

    try {
      if ((signal.type === 'offer' || signal.type === 'ice-restart') && signal.sdp) {
        if (this.pc.signalingState !== 'stable') {
          await this.pc.setLocalDescription({ type: 'rollback' }).catch(() => {});
        }
        await this.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
        await this.flushPendingCandidates();
        const answer = await this.pc.createAnswer();
        const appliedAnswer = await this.setLocalDescriptionSafely(answer);
        await this.sendSignal({
          callId: this.callId,
          senderId: this.currentUserId,
          targetId: this.targetUserId,
          type: 'answer',
          sdp: appliedAnswer,
        });
      } else if (signal.type === 'answer' && signal.sdp) {
        if (this.pc.signalingState === 'have-local-offer') {
          await this.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
          await this.flushPendingCandidates();
        }
      } else if (signal.type === 'candidate' && signal.candidate) {
        if (!this.pc.remoteDescription || !this.pc.remoteDescription.type) {
          this.pendingCandidates.push(signal.candidate);
        } else {
          try {
            await this.pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
          } catch {}
        }
      }
    } catch (err: any) {
      console.warn('WebRTC signal handling notice:', err.message);
    }
  }

  private async flushPendingCandidates() {
    if (!this.pc || !this.pc.remoteDescription) return;
    const candidates = [...this.pendingCandidates];
    this.pendingCandidates = [];
    for (const cand of candidates) {
      try {
        await this.pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch {}
    }
  }

  private startSignalingPolling() {
    if (typeof window !== 'undefined' && (window as any).BroadcastChannel) {
      try {
        if (!this.broadcastChannel) {
          this.broadcastChannel = new BroadcastChannel(`liveconnect_p2p_signals_${this.callId}`);
          this.broadcastChannel.onmessage = (event) => {
            if (event.data) {
              const sig = event.data;
              if (sig.senderDeviceId && this.currentDeviceId && sig.senderDeviceId === this.currentDeviceId) {
                return;
              }
              const sigKey = `bc_${sig.type}_${JSON.stringify(sig.sdp || sig.candidate || {})}`;
              if (!this.processedSignalIds.has(sigKey)) {
                this.processedSignalIds.add(sigKey);
                this.handleIncomingSignal(sig);
              }
            }
          };
        }
      } catch {}
    }

    if (this.signalingMode === 'firestore' && isFirebaseSessionActive(this.currentUserId)) {
      // 1. Watch call document for offerSdp / answerSdp
      const unsubCallDoc = onSnapshot(
        doc(db, 'calls', this.callId),
        async (snap) => {
          if (this.isClosed || !this.pc || !snap.exists()) return;
          const d = snap.data();

          if (!this.isCaller && d.offerSdp && d.offerSdp !== this.lastProcessedOfferSdp) {
            this.lastProcessedOfferSdp = d.offerSdp;
            try {
              const parsedSdp = JSON.parse(d.offerSdp) as RTCSessionDescriptionInit;
              await this.handleIncomingSignal({
                callId: this.callId,
                senderId: this.callerId,
                targetId: this.currentUserId,
                type: 'offer',
                sdp: parsedSdp,
              });
            } catch (err) {
              console.warn('Invalid remote offerSdp payload:', err);
            }
          } else if (this.isCaller && d.answerSdp && d.answerSdp !== this.lastProcessedAnswerSdp) {
            this.lastProcessedAnswerSdp = d.answerSdp;
            try {
              const parsedSdp = JSON.parse(d.answerSdp) as RTCSessionDescriptionInit;
              await this.handleIncomingSignal({
                callId: this.callId,
                senderId: this.calleeId,
                targetId: this.currentUserId,
                type: 'answer',
                sdp: parsedSdp,
              });
            } catch (err) {
              console.warn('Invalid remote answerSdp payload:', err);
            }
          }
        },
        (err) => {
          if (!auth.currentUser) return;
          console.warn('Call signaling listener error:', err?.message || err);
        }
      );

      // 2. Watch peer ICE candidates using rule-compliant single participant filter
      const iceQuery = query(
        collection(db, 'calls', this.callId, 'ice_candidates'),
        where(this.isCaller ? 'callerId' : 'calleeId', '==', this.currentUserId)
      );

      const unsubIce = onSnapshot(
        iceQuery,
        async (snap) => {
          if (this.isClosed || !this.pc) return;
          for (const change of snap.docChanges()) {
            if (change.type !== 'added') continue;
            const d = change.doc.data();
            if (!d || d.senderId === this.currentUserId) continue;
            const sigKey = `fs_ice_${change.doc.id}`;
            if (this.processedSignalIds.has(sigKey)) continue;
            this.processedSignalIds.add(sigKey);
            try {
              const candObj = JSON.parse(d.candidate) as RTCIceCandidateInit;
              await this.handleIncomingSignal({
                callId: this.callId,
                senderId: d.senderId,
                targetId: this.currentUserId,
                type: 'candidate',
                candidate: candObj,
              });
            } catch {}
          }
        },
        () => {
          if (!auth.currentUser) return;
        }
      );

      this.firestoreUnsubs.push(unsubCallDoc, unsubIce);
      return;
    }

    this.pollInterval = setInterval(async () => {
      if (this.isClosed || !this.pc) return;
      try {
        const authHeaders = await getAuthHeaders().catch(() => ({}));
        const res = await fetch('/api/calls/signals', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({
            callId: this.callId,
            targetId: this.currentUserId,
            deviceId: this.currentDeviceId,
          }),
        });

        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data.signals)) {
            for (const sig of data.signals) {
              if (sig.senderDeviceId && this.currentDeviceId && sig.senderDeviceId === this.currentDeviceId) {
                continue;
              }
              const sigKey = `${sig.id || ''}_${sig.type}_${JSON.stringify(sig.sdp || sig.candidate || {})}`;
              if (!this.processedSignalIds.has(sigKey)) {
                this.processedSignalIds.add(sigKey);
                await this.handleIncomingSignal(sig);
              }
            }
          }
        }
      } catch {}
    }, 350);
  }

  public setAudioEnabled(enabled: boolean) {
    if (this.localStream) {
      this.localStream.getAudioTracks().forEach((t) => {
        t.enabled = enabled;
      });
    }
    if (this.pc) {
      this.pc.getSenders().forEach((sender) => {
        if (sender.track && sender.track.kind === 'audio') {
          sender.track.enabled = enabled;
        }
      });
    }
  }

  public setVideoEnabled(enabled: boolean) {
    if (this.localStream) {
      this.localStream.getVideoTracks().forEach((t) => {
        t.enabled = enabled;
      });
    }
    if (this.pc) {
      this.pc.getSenders().forEach((sender) => {
        if (sender.track && sender.track.kind === 'video') {
          sender.track.enabled = enabled;
        }
      });
    }
  }

  public async replaceVideoTrack(newTrack: MediaStreamTrack) {
    if (this.pc) {
      const sender = this.pc.getSenders().find((s) => s.track && s.track.kind === 'video');
      if (sender) {
        try {
          await sender.replaceTrack(newTrack);
        } catch (e) {
          console.warn('Failed to replace video sender track:', e);
        }
      }
    }
  }

  public async sendHangup() {
    try {
      await this.sendSignal({
        callId: this.callId,
        senderId: this.currentUserId,
        targetId: this.targetUserId,
        type: 'hangup',
      });
    } catch {}
  }

  public close() {
    this.isClosed = true;
    this.firestoreUnsubs.forEach((u) => {
      try {
        u();
      } catch {}
    });
    this.firestoreUnsubs = [];

    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
    if (this.statsInterval) {
      clearInterval(this.statsInterval);
      this.statsInterval = null;
    }
    if (this.audioLevelInterval) {
      clearInterval(this.audioLevelInterval);
      this.audioLevelInterval = null;
    }
    if (this.offerRetryInterval) {
      clearInterval(this.offerRetryInterval);
      this.offerRetryInterval = null;
    }
    if (typeof window !== 'undefined' && this.onlineHandler) {
      window.removeEventListener('online', this.onlineHandler);
      this.onlineHandler = null;
    }
    if (
      typeof navigator !== 'undefined' &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.removeEventListener === 'function' &&
      this.deviceChangeHandler
    ) {
      navigator.mediaDevices.removeEventListener('devicechange', this.deviceChangeHandler);
      this.deviceChangeHandler = null;
    }
    if (this.broadcastChannel) {
      try {
        this.broadcastChannel.close();
      } catch {}
      this.broadcastChannel = null;
    }
    if (this.pc) {
      this.pc.ontrack = null;
      this.pc.onicecandidate = null;
      this.pc.onconnectionstatechange = null;
      this.pc.oniceconnectionstatechange = null;
      this.pc.close();
      this.pc = null;
    }
    this.remoteStream.getTracks().forEach((t) => t.stop());
  }
}
