import { useState, useEffect, useRef, useCallback } from 'react';
import {
  collection,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  query,
  where,
  limit,
  onSnapshot,
  serverTimestamp,
} from 'firebase/firestore';
import { WebRTCP2PSession, refreshIceConfiguration } from '@/src/lib/webrtc/p2p-session';
import { audioTones } from '@/src/lib/audio-tones';
import { ensureNativeCallPermissions, setNativeSpeakerphone, resetNativeAudioMode } from '@/src/lib/audioRoute';
import { notificationService } from '@/src/lib/notification-service';
import { Call, CallType, Profile, ActiveCallState, ConnectionState } from '@/src/types';
import type { EndedCallSummary } from '@/src/components/calls/CallEndedPanel';
import { recordCallInHistory, updateCallInHistory } from './useCallHistory';
import { insertCallLogIntoChat, formatCallDurationText } from '@/src/lib/callChatLog';
import { admobService } from '@/src/lib/admob/admob-service';
import { getClientDeviceId, generateUUID } from '@/src/lib/utils';
import {
  db,
  auth,
  isFirebaseSessionActive,
  OperationType,
  handleFirestoreError,
  tsToIso,
  sanitizeStr,
  sanitizeOptionalStr,
} from '@/src/lib/firebase/client';
import { confirmOrRepairFriendshipFs, fetchPublicProfileFs } from '@/src/lib/firebase/services';
import { isOfflineOrUnavailableError, restCommitWrites } from '@/src/lib/firebase/restFallback';
import { getAuthHeaders } from '@/src/lib/authHeader';
import { reportTelemetry } from '@/src/lib/bannedWordsCheck';

function createFallbackProfile(id: string, name = 'Caller'): Profile {
  return {
    id,
    username: name.toLowerCase().replace(/\s+/g, '_'),
    display_name: name,
    avatar_url: null,
    bio: null,
    is_online: true,
    last_seen: new Date().toISOString(),
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
}

function generateCallUUID(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

const TERMINAL_CALL_STATUSES = ['ended', 'rejected', 'cancelled', 'missed', 'failed'];

async function safeUpdateFirestoreCall(callId: string, patch: Record<string, any>): Promise<void> {
  try {
    const callRef = doc(db, 'calls', callId);
    const snap = await getDoc(callRef);
    if (!snap.exists()) return;
    if (TERMINAL_CALL_STATUSES.includes(snap.data()?.status)) return;
    await updateDoc(callRef, {
      ...patch,
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Silent guard against concurrent terminal transitions
  }
}

// Studio Voice Audio Constraints with Multi-Browser Acoustic Echo Cancellation (AEC)
export const HD_CALL_AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: { ideal: true },
  noiseSuppression: { ideal: true },
  autoGainControl: { ideal: true },
  channelCount: { ideal: 1 },
  googEchoCancellation: true,
  googEchoCancellation2: true,
  googAutoGainControl: true,
  googNoiseSuppression: true,
  googHighpassFilter: true,
  googTypingNoiseDetection: true,
  googAudioMirroring: false,
} as any;

// High Definition (720p 30fps) Video Constraints (Mobile-safe ideal parameters)
export const HD_CALL_VIDEO_CONSTRAINTS: MediaTrackConstraints = {
  facingMode: 'user',
  width: { ideal: 1280 },
  height: { ideal: 720 },
};

export function useCall(currentUser?: Profile | null) {
  const [incomingCall, setIncomingCall] = useState<Call | null>(null);
  const [activeCallState, setActiveCallState] = useState<ActiveCallState | null>(null);
  const [endedCallSummary, setEndedCallSummary] = useState<EndedCallSummary | null>(null);
  const [connectionState, setConnectionState] = useState<ConnectionState>(ConnectionState.Disconnected);
  const [callError, setCallError] = useState<string | null>(null);
  const [localStreamVersion, setLocalStreamVersion] = useState<number>(0);
  const [remoteStreamVersion, setRemoteStreamVersion] = useState<number>(0);
  const [hasRemoteVideo, setHasRemoteVideo] = useState<boolean>(false);
  const [remoteAudioLevel, setRemoteAudioLevel] = useState<number>(0);

  const currentUserRef = useRef<Profile | null | undefined>(currentUser);
  currentUserRef.current = currentUser;

  const activeCallStateRef = useRef<ActiveCallState | null>(null);
  activeCallStateRef.current = activeCallState;

  const lastPublishedEndedCallIdRef = useRef<string | null>(null);
  const publishEndedCallSummary = useCallback((summary: EndedCallSummary) => {
    if (!summary.callId || lastPublishedEndedCallIdRef.current === summary.callId) return;
    lastPublishedEndedCallIdRef.current = summary.callId;
    setEndedCallSummary(summary);
  }, []);
  const dismissEndedCall = useCallback(() => {
    setEndedCallSummary(null);
  }, []);

  const incomingCallRef = useRef<Call | null>(null);
  incomingCallRef.current = incomingCall;

  const incomingCallReceivedAtRef = useRef<number>(0);
  const isAnsweringRef = useRef<boolean>(false);
  const answeredCallIdsRef = useRef<Set<string>>(new Set<string>());
  const connectingCallIdRef = useRef<string | null>(null);

  const p2pSessionRef = useRef<WebRTCP2PSession | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const acquireMediaPromiseRef = useRef<Promise<MediaStream | null> | null>(null);
  const durationIntervalRef = useRef<any>(null);
  const callStartTimeRef = useRef<number | null>(null);
  const callTimeoutRef = useRef<any>(null);
  const callBusRef = useRef<BroadcastChannel | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const callTransportRef = useRef<Map<string, 'firestore' | 'api'>>(new Map());

  const getCallTransport = useCallback(
    (callId?: string | null): 'firestore' | 'api' => {
      if (callId) {
        const tracked = callTransportRef.current.get(callId);
        if (tracked) return tracked;
      }
      const uid = currentUserRef.current?.id;
      return uid && isFirebaseSessionActive(uid) ? 'firestore' : 'api';
    },
    []
  );

  useEffect(() => {
    admobService.initialize().catch(() => {});
    refreshIceConfiguration().catch(() => {});
  }, []);

  const startDurationTimer = useCallback(() => {
    if (durationIntervalRef.current) return;
    const startTime = callStartTimeRef.current || Date.now();
    callStartTimeRef.current = startTime;
    durationIntervalRef.current = setInterval(() => {
      const elapsed = Math.floor((Date.now() - startTime) / 1000);
      setActiveCallState((prev) => {
        if (!prev) return null;
        if (prev.durationSeconds === elapsed) return prev;
        return {
          ...prev,
          durationSeconds: elapsed,
        };
      });
    }, 1000);
  }, []);

  const clearCallTimers = useCallback(() => {
    if (durationIntervalRef.current) {
      clearInterval(durationIntervalRef.current);
      durationIntervalRef.current = null;
    }
    callStartTimeRef.current = null;
    if (callTimeoutRef.current) {
      clearTimeout(callTimeoutRef.current);
      callTimeoutRef.current = null;
    }
  }, []);

  const cleanupMediaSession = useCallback(async () => {
    clearCallTimers();
    audioTones.stop();
    isAnsweringRef.current = false;
    connectingCallIdRef.current = null;
    acquireMediaPromiseRef.current = null;

    if (p2pSessionRef.current) {
      try {
        p2pSessionRef.current.close();
      } catch {
        // ignore
      }
      p2pSessionRef.current = null;
    }

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      localStreamRef.current = null;
    }

    if (localVideoRef.current) {
      localVideoRef.current.srcObject = null;
    }
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = null;
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = null;
    }
    if (typeof window !== 'undefined') {
      (window as any).__liveconnect_active_remote_stream = null;
    }
    remoteStreamRef.current = null;
    setHasRemoteVideo(false);
    setRemoteAudioLevel(0);
    setLocalStreamVersion((v) => v + 1);
    setRemoteStreamVersion((v) => v + 1);

    resetNativeAudioMode().catch(() => {});
    notificationService.cancelCallNotifications();
    setConnectionState(ConnectionState.Disconnected);
  }, [clearCallTimers]);

  const attachLocalStreamToVideoEl = useCallback((stream: MediaStream | null) => {
    const el = localVideoRef.current;
    if (!el || !stream) return;
    const videoTracks = stream.getVideoTracks();
    if (videoTracks.length === 0) return;
    el.muted = true;
    el.defaultMuted = true;
    const currentSrc = el.srcObject as MediaStream | null;
    if (!currentSrc || currentSrc.getVideoTracks()[0]?.id !== videoTracks[0].id) {
      el.srcObject = new MediaStream(videoTracks);
    }
    el.play().catch(() => {});
  }, []);

  const attachRemoteStreamToElements = useCallback((stream: MediaStream | null, isVideoCall: boolean) => {
    if (!stream) return;

    const audioEl = remoteAudioRef.current;
    const audioTracks = stream.getAudioTracks();
    if (audioEl && audioTracks.length > 0) {
      const currentAudioSrc = audioEl.srcObject as MediaStream | null;
      if (!currentAudioSrc || currentAudioSrc.getAudioTracks()[0]?.id !== audioTracks[0].id) {
        audioEl.srcObject = new MediaStream(audioTracks);
      }
      audioEl.muted = false;
      audioEl.volume = 1.0;
      audioEl.play().catch(() => {});
    }

    if (isVideoCall) {
      const videoEl = remoteVideoRef.current;
      const videoTracks = stream.getVideoTracks();
      if (videoTracks.length > 0) {
        setHasRemoteVideo(true);
        if (videoEl) {
          videoEl.muted = true;
          videoEl.defaultMuted = true;
          const currentVideoSrc = videoEl.srcObject as MediaStream | null;
          if (!currentVideoSrc || currentVideoSrc.getVideoTracks()[0]?.id !== videoTracks[0].id) {
            videoEl.srcObject = new MediaStream(videoTracks);
          }
          videoEl.play().catch(() => {});
        }
      }
    }
  }, []);

  const acquireLocalMedia = useCallback(async (isVideo: boolean): Promise<MediaStream | null> => {
    if (localStreamRef.current) {
      const hasAudio = localStreamRef.current.getAudioTracks().some((t) => t.readyState === 'live');
      const hasVideo = !isVideo || localStreamRef.current.getVideoTracks().some((t) => t.readyState === 'live');
      if (hasAudio && hasVideo) {
        if (isVideo) attachLocalStreamToVideoEl(localStreamRef.current);
        return localStreamRef.current;
      }
    }

    if (acquireMediaPromiseRef.current) {
      return acquireMediaPromiseRef.current;
    }

    const promise = (async (): Promise<MediaStream | null> => {
      try {
        // Explicitly request native Android runtime permissions before calling WebView getUserMedia()
        const nativePerms = await ensureNativeCallPermissions(isVideo);
        if (!nativePerms.audioGranted) {
          setCallError(
            'Microphone permission denied. Please allow Microphone permission in Android App Settings to hear and send voice.'
          );
          if (!isVideo || !nativePerms.cameraGranted) {
            return null;
          }
        }
        const canRequestVideo = isVideo && nativePerms.cameraGranted;
        if (isVideo && !nativePerms.cameraGranted) {
          setCallError(
            'Camera permission denied. Please allow Camera permission in Android App Settings for video calls.'
          );
        }

        if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
          setCallError('Camera/microphone access is not available on this device.');
          return null;
        }

        let stream: MediaStream | null = null;
        const audioTryList: (MediaTrackConstraints | boolean)[] = [
          HD_CALL_AUDIO_CONSTRAINTS,
          {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          true,
        ];
        const videoTryList: (MediaTrackConstraints | boolean)[] = canRequestVideo
          ? [
              HD_CALL_VIDEO_CONSTRAINTS,
              { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
              { facingMode: 'user' },
              true,
            ]
          : [false];

        let lastErr: any = null;
        for (const audioConstraint of audioTryList) {
          for (const videoConstraint of videoTryList) {
            try {
              stream = await navigator.mediaDevices.getUserMedia({
                audio: nativePerms.audioGranted ? audioConstraint : false,
                video: videoConstraint,
              });
              if (stream) break;
            } catch (err: any) {
              lastErr = err;
            }
          }
          if (stream) break;
        }

        // If video+audio failed on a device with a busy camera, fall back to audio-only so voice still works
        if (!stream && canRequestVideo && nativePerms.audioGranted) {
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
              video: false,
            });
            setCallError('Camera could not be opened. Continuing with audio only.');
          } catch (err: any) {
            lastErr = err;
          }
        }

        if (!stream) {
          if (lastErr?.name === 'NotAllowedError' || lastErr?.name === 'PermissionDeniedError') {
            setCallError(
              'Microphone/camera permission is required. Please allow permissions in your app settings.'
            );
          } else {
            setCallError('Could not access microphone or camera. Please check app permissions and try again.');
          }
          return null;
        }

        localStreamRef.current = stream;
        setLocalStreamVersion((v) => v + 1);
        if (isVideo) {
          attachLocalStreamToVideoEl(stream);
        }
        return stream;
      } catch (err: any) {
        console.warn('Could not acquire local camera/mic stream:', err);
        setCallError('Could not access microphone or camera. Please allow permissions and try again.');
        return null;
      } finally {
        acquireMediaPromiseRef.current = null;
      }
    })();

    acquireMediaPromiseRef.current = promise;
    return promise;
  }, [attachLocalStreamToVideoEl]);

  // Connect to Direct WebRTC 1-to-1 P2P Media Session
  const connectToCallRoom = useCallback(async (call: Call, isVideo: boolean) => {
    if (connectingCallIdRef.current === call.id || p2pSessionRef.current) {
      return;
    }
    connectingCallIdRef.current = call.id;

    try {
      const user = currentUserRef.current;
      if (!user) return;

      // Start timer immediately so call duration always counts cleanly once accepted
      startDurationTimer();

      // Switch Android audio to voice communication mode & loudspeaker before media starts
      setNativeSpeakerphone(true).catch(() => {});

      const stream = await acquireLocalMedia(isVideo);
      if (!activeCallStateRef.current || activeCallStateRef.current.call.id !== call.id) {
        return;
      }

      const activeLocalStream = stream || localStreamRef.current || new MediaStream();

      if (p2pSessionRef.current) {
        return;
      }

      setConnectionState(ConnectionState.Connecting);
      audioTones.releaseForCall();

      const peerId = call.caller_id === user.id ? call.callee_id : call.caller_id;
      const isCaller = call.caller_id === user.id;
      const targetDeviceId = isCaller ? call.calleeDeviceId : call.callerDeviceId;
      const currentDeviceId = getClientDeviceId();
      const transportMode = getCallTransport(call.id);

      const p2p = new WebRTCP2PSession(
        call.id,
        user.id,
        peerId,
        isCaller,
        {
          onConnected: () => {
            setConnectionState(ConnectionState.Connected);
            audioTones.releaseForCall();
            setNativeSpeakerphone(true).catch(() => {});
          },
          onReconnecting: () => {
            setConnectionState(ConnectionState.Reconnecting);
          },
          onDisconnected: () => {
            setConnectionState(ConnectionState.Disconnected);
          },
          onRemoteTrack: (track, remoteStream) => {
            remoteStreamRef.current = remoteStream;
            if (typeof window !== 'undefined') {
              (window as any).__liveconnect_active_remote_stream = remoteStream;
            }
            if (track.kind === 'video') {
              setHasRemoteVideo(true);
            }
            track.onunmute = () => {
              setRemoteStreamVersion((v) => v + 1);
              attachRemoteStreamToElements(remoteStream, isVideo);
            };
            track.onended = () => {
              if (track.kind === 'video') {
                setHasRemoteVideo(remoteStream.getVideoTracks().some((t) => t.readyState === 'live'));
              }
            };
            setRemoteStreamVersion((v) => v + 1);
            attachRemoteStreamToElements(remoteStream, isVideo);
          },
          onRemoteAudioLevel: (level) => {
            setRemoteAudioLevel(level);
          },
          onError: (err) => {
            console.warn('WebRTC P2P notice:', err.message);
            setCallError(err.message || 'Connection issue during call');
          },
          onNetworkQualityChange: (quality) => {
            setActiveCallState((prev) => (prev ? { ...prev, networkQuality: quality } : null));
          },
        },
        currentDeviceId,
        targetDeviceId,
        transportMode
      );

      p2pSessionRef.current = p2p;
      await p2p.start(activeLocalStream, isVideo);
    } catch (err: any) {
      console.error('Call connection setup error:', err);
      setCallError(err.message || 'Could not connect to call');
    } finally {
      if (connectingCallIdRef.current === call.id) {
        connectingCallIdRef.current = null;
      }
    }
  }, [acquireLocalMedia, attachRemoteStreamToElements, startDurationTimer, getCallTransport]);

  // Subscribe to incoming calls (Firestore real-time when signed in with Firebase; BroadcastChannel + polling otherwise)
  useEffect(() => {
    if (!currentUser?.id) return;

    if (isFirebaseSessionActive(currentUser.id)) {
      const incomingQuery = query(
        collection(db, 'calls'),
        where('calleeId', '==', currentUser.id),
        limit(30)
      );

      const unsubIncoming = onSnapshot(
        incomingQuery,
        async (snap) => {
          if (activeCallStateRef.current) return;

          const now = Date.now();
          let matchedCall: Call | null = null;

          for (const docSnap of snap.docs) {
            const d = docSnap.data();
            if (!d) continue;
            if (d.status !== 'calling' && d.status !== 'ringing') continue;
            if (answeredCallIdsRef.current.has(docSnap.id) || isAnsweringRef.current) continue;
            if (d.callerDeviceId && d.callerDeviceId === getClientDeviceId()) continue;

            const createdIso = tsToIso(d.createdAt);
            const ageMs = now - new Date(createdIso).getTime();
            if (ageMs > 60000) continue;

            const callerProf =
              (await fetchPublicProfileFs(d.callerId).catch(() => null)) ||
              ({
                id: d.callerId,
                username: d.callerUsername || 'user',
                display_name: d.callerDisplayName || d.callerUsername || 'Caller',
                avatar_url: d.callerAvatarUrl || null,
                bio: null,
                is_online: true,
                last_seen: createdIso,
                created_at: createdIso,
                updated_at: createdIso,
              } as Profile);

            matchedCall = {
              id: docSnap.id,
              caller_id: d.callerId,
              callee_id: d.calleeId,
              callerDeviceId: d.callerDeviceId,
              calleeDeviceId: d.calleeDeviceId,
              call_type: d.callType,
              status: d.status,
              room_name: d.roomName,
              started_at: createdIso,
              answered_at: d.answeredAt ? tsToIso(d.answeredAt) : null,
              ended_at: d.endedAt ? tsToIso(d.endedAt) : null,
              created_at: createdIso,
              updated_at: tsToIso(d.updatedAt),
              caller: callerProf,
            };
            break;
          }

          if (matchedCall) {
            callTransportRef.current.set(matchedCall.id, 'firestore');
            const currentIncoming = incomingCallRef.current;
            if (!currentIncoming || currentIncoming.id !== matchedCall.id) {
              incomingCallReceivedAtRef.current = Date.now();
              setIncomingCall(matchedCall);

              recordCallInHistory(currentUser.id, {
                ...matchedCall,
                peer: matchedCall.caller || createFallbackProfile(matchedCall.caller_id, 'Caller'),
                direction: 'incoming',
                isMissed: false,
                durationFormatted: 'Ringing...',
              });

              const isCallSoundEnabled = localStorage.getItem('liveconnect_perm_call_sound') !== 'false';
              audioTones.startIncomingRingtone({ playAudio: isCallSoundEnabled });

              const callerName = matchedCall.caller?.display_name || 'Someone';
              notificationService.sendNotification({
                title: `Incoming ${matchedCall.call_type === 'video' ? 'Video' : 'Voice'} Call`,
                body: `${callerName} is calling you on LiveConnect...`,
                icon: matchedCall.caller?.avatar_url || '/icon.svg',
                tag: `call-${matchedCall.id}`,
                category: 'call',
              });

              if (matchedCall.status === 'calling') {
                safeUpdateFirestoreCall(matchedCall.id, { status: 'ringing' });
              }
            }
          }
        },
        (err) => {
          if (!auth.currentUser) return;
          handleFirestoreError(err, OperationType.LIST, 'calls');
        }
      );

      // Hybrid fallback poll: allows Passkey/2-Step SQLite users or API-fallback callers to ring Firebase users
      let hybridIncomingInFlight = false;
      let hybridIncomingBackoffUntil = 0;
      const hybridIncomingPoll = setInterval(async () => {
        if (activeCallStateRef.current || incomingPollStopped) return;
        if (hybridIncomingInFlight || Date.now() < hybridIncomingBackoffUntil) return;
        if (!incomingCallRef.current && typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        hybridIncomingInFlight = true;
        try {
          const authHeaders = await getAuthHeaders().catch(() => ({}));
          const res = await fetch('/api/calls/incoming', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders },
            body: JSON.stringify({
              userId: currentUser.id,
              username: currentUser.username,
              deviceId: getClientDeviceId(),
            }),
          });
          if (res.status === 429) {
            hybridIncomingBackoffUntil = Date.now() + 12_000;
            return;
          }
          if (!res.ok) return;
          const data = await res.json().catch(() => null);
          const foundCall = Array.isArray(data?.calls) && data.calls.length > 0 ? (data.calls[0] as Call) : null;
          if (!foundCall) return;
          if (answeredCallIdsRef.current.has(foundCall.id) || isAnsweringRef.current) return;

          callTransportRef.current.set(foundCall.id, 'api');
          const currentIncoming = incomingCallRef.current;
          if (!currentIncoming || currentIncoming.id !== foundCall.id) {
            incomingCallReceivedAtRef.current = Date.now();
            setIncomingCall(foundCall);

            const fallbackPeer = createFallbackProfile(foundCall.caller_id, 'Caller');
            recordCallInHistory(currentUser.id, {
              ...foundCall,
              peer: foundCall.caller || fallbackPeer,
              direction: 'incoming',
              isMissed: false,
              durationFormatted: 'Ringing...',
            });

            const isCallSoundEnabled = localStorage.getItem('liveconnect_perm_call_sound') !== 'false';
            audioTones.startIncomingRingtone({ playAudio: isCallSoundEnabled });

            const callerName = foundCall.caller?.display_name || 'Someone';
            notificationService.sendNotification({
              title: `Incoming ${foundCall.call_type === 'video' ? 'Video' : 'Voice'} Call`,
              body: `${callerName} is calling you on LiveConnect...`,
              icon: foundCall.caller?.avatar_url || '/icon.svg',
              tag: `call-${foundCall.id}`,
              category: 'call',
            });

            void getAuthHeaders()
              .catch(() => ({}))
              .then((authHeaders) =>
                fetch('/api/calls/action', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', ...authHeaders },
                  body: JSON.stringify({ callId: foundCall.id, action: 'ring' }),
                })
              )
              .catch(() => {});
          }
        } catch {
          // ignore hybrid incoming poll error
        } finally {
          hybridIncomingInFlight = false;
        }
      }, 2500);

      let incomingPollStopped = false;
      return () => {
        incomingPollStopped = true;
        clearInterval(hybridIncomingPoll);
        unsubIncoming();
      };
    }

    const handleSignal = async (data: any) => {
      if (!data || !data.type) return;

      if (data.type === 'CALL_RINGING') {
        const incoming = data.call as Call;
        if (
          incoming &&
          incoming.callee_id === currentUser.id &&
          !activeCallStateRef.current &&
          incoming.callerDeviceId !== getClientDeviceId()
        ) {
          const callerProfile = data.callerMeta || incoming.caller;
          const fullCall: Call = {
            ...incoming,
            caller: callerProfile,
          };
          incomingCallReceivedAtRef.current = Date.now();
          setIncomingCall(fullCall);

          const fallbackPeer = createFallbackProfile(incoming.caller_id, 'Caller');
          recordCallInHistory(currentUser.id, {
            ...fullCall,
            peer: callerProfile || fallbackPeer,
            direction: 'incoming',
            isMissed: false,
            durationFormatted: 'Ringing...',
          });

          const isCallSoundEnabled = localStorage.getItem('liveconnect_perm_call_sound') !== 'false';
          audioTones.startIncomingRingtone({ playAudio: isCallSoundEnabled });

          const callerName = callerProfile?.display_name || 'Someone';
          notificationService.sendNotification({
            title: `Incoming ${incoming.call_type === 'video' ? 'Video' : 'Voice'} Call`,
            body: `${callerName} is calling you on LiveConnect...`,
            icon: callerProfile?.avatar_url || '/icon.svg',
            tag: `call-${incoming.id}`,
            category: 'call',
          });
        }
      } else if (data.type === 'CALL_ACCEPTED') {
        const currentActive = activeCallStateRef.current;
        if (currentActive && currentActive.call.id === data.callId) {
          audioTones.stop();
          audioTones.playConnectedSound();
          if (callTimeoutRef.current) {
            clearTimeout(callTimeoutRef.current);
            callTimeoutRef.current = null;
          }
          const nextActive = { ...currentActive, status: 'connected' as const };
          activeCallStateRef.current = nextActive;
          setActiveCallState(nextActive);
          updateCallInHistory(currentUser.id, data.callId, {
            status: 'accepted',
            answered_at: new Date().toISOString(),
            durationFormatted: 'Connected',
          });
          if (currentActive.isCaller) {
            await connectToCallRoom(currentActive.call, currentActive.call.call_type === 'video');
          }
        }
      } else if (['CALL_REJECTED', 'CALL_CANCELLED', 'CALL_ENDED'].includes(data.type)) {
        if (incomingCallRef.current && incomingCallRef.current.id === data.callId) {
          audioTones.stop();
          setIncomingCall(null);
          updateCallInHistory(currentUser.id, data.callId, {
            status: data.type === 'CALL_REJECTED' ? 'rejected' : 'cancelled',
            ended_at: new Date().toISOString(),
            durationFormatted: data.type === 'CALL_REJECTED' ? 'Declined' : 'Cancelled',
          });
        }
        if (activeCallStateRef.current && activeCallStateRef.current.call.id === data.callId) {
          const closingActive = activeCallStateRef.current;
          const wasConnected =
            closingActive.status === 'connected' ||
            (closingActive.durationSeconds || 0) > 0;
          const callId = data.callId;
          audioTones.playCallEndedSound();
          const durationSecs =
            typeof data.duration === 'number'
              ? data.duration
              : closingActive.durationSeconds || 0;
          const durationFormatted = formatCallDurationText(durationSecs);
          activeCallStateRef.current = null;
          await cleanupMediaSession();
          setActiveCallState(null);
          updateCallInHistory(currentUser.id, data.callId, {
            status: 'ended',
            ended_at: new Date().toISOString(),
            durationFormatted: durationFormatted || 'Call ended',
          });

          const terminalStatus: EndedCallSummary['status'] =
            data.type === 'CALL_REJECTED'
              ? 'rejected'
              : data.type === 'CALL_CANCELLED'
                ? 'cancelled'
                : wasConnected
                  ? 'ended'
                  : 'missed';

          publishEndedCallSummary({
            callId,
            peer: closingActive.peer,
            callType: closingActive.call.call_type,
            durationSeconds: durationSecs,
            status: terminalStatus,
            endedAt: Date.now(),
          });

          if (wasConnected) {
            admobService.showPostCallInterstitial(callId, true).catch(() => {});
          }
        }
      }
    };

    if (typeof BroadcastChannel !== 'undefined') {
      const bus = new BroadcastChannel('liveconnect_calls_bus');
      callBusRef.current = bus;
      bus.onmessage = (event) => handleSignal(event.data);
    }

    const handleStorageEvent = (e: StorageEvent) => {
      if (e.key === 'liveconnect_cross_tab_call_signal' && e.newValue) {
        try {
          const parsed = JSON.parse(e.newValue);
          handleSignal(parsed);
        } catch {
          // ignore
        }
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', handleStorageEvent);
    }

    let incomingPollInFlight = false;
    let incomingBackoffUntil = 0;

    const incomingPollInterval = setInterval(async () => {
      if (activeCallStateRef.current) return;
      if (incomingPollInFlight) return;
      if (Date.now() < incomingBackoffUntil) return;
      if (!incomingCallRef.current && typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      incomingPollInFlight = true;
      try {
        let foundCall: Call | null = null;

        const authHeaders = await getAuthHeaders().catch(() => ({}));
        const res = await fetch('/api/calls/incoming', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({
            userId: currentUser.id,
            username: currentUser.username,
            deviceId: getClientDeviceId(),
          }),
        });

        if (res.status === 429) {
          incomingBackoffUntil = Date.now() + 10_000;
          return;
        }

        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data.calls) && data.calls.length > 0) {
            foundCall = data.calls[0] as Call;
          }
        }

        if (foundCall) {
          if (answeredCallIdsRef.current.has(foundCall.id) || isAnsweringRef.current) return;
          const currentIncoming = incomingCallRef.current;
          if (!currentIncoming || currentIncoming.id !== foundCall.id) {
            incomingCallReceivedAtRef.current = Date.now();
            setIncomingCall(foundCall);

            const fallbackPeer = createFallbackProfile(foundCall.caller_id, 'Caller');
            recordCallInHistory(currentUser.id, {
              ...foundCall,
              peer: foundCall.caller || fallbackPeer,
              direction: 'incoming',
              isMissed: false,
              durationFormatted: 'Ringing...',
            });

            const isCallSoundEnabled = localStorage.getItem('liveconnect_perm_call_sound') !== 'false';
            audioTones.startIncomingRingtone({ playAudio: isCallSoundEnabled });

            const callerName = foundCall.caller?.display_name || 'Someone';
            notificationService.sendNotification({
              title: `Incoming ${foundCall.call_type === 'video' ? 'Video' : 'Voice'} Call`,
              body: `${callerName} is calling you on LiveConnect...`,
              icon: foundCall.caller?.avatar_url || '/icon.svg',
              tag: `call-${foundCall.id}`,
              category: 'call',
            });

            void getAuthHeaders()
              .catch(() => ({}))
              .then((authHeaders) =>
                fetch('/api/calls/action', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', ...authHeaders },
                  body: JSON.stringify({ callId: foundCall.id, action: 'ring' }),
                })
              )
              .catch(() => {});
          }
        } else if (incomingCallRef.current) {
          if (Date.now() - incomingCallReceivedAtRef.current > 45000) {
            const timedOutCallId = incomingCallRef.current.id;
            audioTones.stop();
            notificationService.cancelCallNotifications();
            setIncomingCall(null);
            updateCallInHistory(currentUser.id, timedOutCallId, {
              status: 'missed',
              isMissed: true,
              ended_at: new Date().toISOString(),
              durationFormatted: 'Missed',
            });
            return;
          }

          const statusAuthHeaders = await getAuthHeaders().catch(() => ({}));
          const statusRes = await fetch('/api/calls/status', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...statusAuthHeaders },
            body: JSON.stringify({ callId: incomingCallRef.current.id }),
          });
          if (statusRes.ok) {
            const statusData = await statusRes.json();
            if (
              statusData &&
              statusData.status &&
              ['cancelled', 'ended', 'rejected', 'missed'].includes(statusData.status)
            ) {
              audioTones.stop();
              audioTones.playCallEndedSound();
              setIncomingCall(null);
              updateCallInHistory(currentUser.id, incomingCallRef.current.id, {
                status: statusData.status,
                isMissed: statusData.status !== 'ended',
                ended_at: new Date().toISOString(),
                durationFormatted: statusData.status === 'rejected' ? 'Declined' : 'Missed',
              });
            }
          }
        }
      } catch {
        // network polling fallback
      } finally {
        incomingPollInFlight = false;
      }
    }, 1500);

    return () => {
      clearInterval(incomingPollInterval);
      if (typeof window !== 'undefined') {
        window.removeEventListener('storage', handleStorageEvent);
      }
      if (callBusRef.current) {
        callBusRef.current.close();
        callBusRef.current = null;
      }
    };
  }, [currentUser?.id, currentUser?.username, connectToCallRoom, cleanupMediaSession]);

  // Monitor an incoming ringing call doc under Firebase or API fallback so cancellation/timeout dismisses modal instantly
  useEffect(() => {
    if (!incomingCall?.id || !currentUser?.id) return;

    const incomingId = incomingCall.id;
    const isFsIncoming = isFirebaseSessionActive(currentUser.id) && getCallTransport(incomingId) === 'firestore';

    if (isFsIncoming) {
      const unsub = onSnapshot(
        doc(db, 'calls', incomingId),
        (snap) => {
          if (!snap.exists()) return;
          const d = snap.data();
          if (TERMINAL_CALL_STATUSES.includes(d.status)) {
            audioTones.stop();
            audioTones.playCallEndedSound();
            setIncomingCall(null);
            updateCallInHistory(currentUser.id, incomingId, {
              status: d.status,
              isMissed: d.status !== 'ended',
              ended_at: new Date().toISOString(),
              durationFormatted: d.status === 'rejected' ? 'Declined' : 'Missed',
            });
          }
        },
        () => {}
      );

      const expireTimer = setTimeout(() => {
        if (incomingCallRef.current?.id === incomingId) {
          audioTones.stop();
          setIncomingCall(null);
          updateCallInHistory(currentUser.id, incomingId, {
            status: 'missed',
            isMissed: true,
            ended_at: new Date().toISOString(),
            durationFormatted: 'Missed',
          });
        }
      }, 45000);

      return () => {
        unsub();
        clearTimeout(expireTimer);
      };
    }

    if (isFirebaseSessionActive(currentUser.id)) {
      const apiCancelPoll = setInterval(async () => {
        if (incomingCallRef.current?.id !== incomingId) return;
        try {
          const pollAuthHeaders = await getAuthHeaders().catch(() => ({}));
          const res = await fetch('/api/calls/status', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...pollAuthHeaders },
            body: JSON.stringify({ callId: incomingId }),
          });
          if (!res.ok) return;
          const data = await res.json().catch(() => null);
          if (data?.status && TERMINAL_CALL_STATUSES.includes(data.status)) {
            audioTones.stop();
            audioTones.playCallEndedSound();
            setIncomingCall(null);
            updateCallInHistory(currentUser.id, incomingId, {
              status: data.status,
              isMissed: data.status !== 'ended',
              ended_at: new Date().toISOString(),
              durationFormatted: data.status === 'rejected' ? 'Declined' : 'Missed',
            });
          }
        } catch {}
      }, 1500);

      return () => clearInterval(apiCancelPoll);
    }
  }, [incomingCall?.id, currentUser?.id, getCallTransport]);

  // Active call status monitor
  useEffect(() => {
    if (!activeCallState?.call?.id) return;

    const callId = activeCallState.call.id;
    const isCaller = activeCallState.isCaller;
    const transport = getCallTransport(callId);

    if (currentUser?.id && isFirebaseSessionActive(currentUser.id) && transport === 'firestore') {
      const unsub = onSnapshot(
        doc(db, 'calls', callId),
        async (snap) => {
          if (!snap.exists()) return;
          const d = snap.data();
          const currentActive = activeCallStateRef.current;
          if (!currentActive || currentActive.call.id !== callId) return;

          if ((d.status === 'accepted' || d.status === 'connected') && currentActive.status !== 'connected') {
            audioTones.stop();
            audioTones.playConnectedSound();
            if (callTimeoutRef.current) {
              clearTimeout(callTimeoutRef.current);
              callTimeoutRef.current = null;
            }
            if (d.calleeDeviceId) {
              currentActive.call.calleeDeviceId = d.calleeDeviceId;
            }
            const nextActive = { ...currentActive, status: 'connected' as const };
            activeCallStateRef.current = nextActive;
            setActiveCallState(nextActive);
            updateCallInHistory(currentUser.id, callId, {
              status: 'accepted',
              answered_at: new Date().toISOString(),
              durationFormatted: 'Connected',
            });
            if (isCaller) {
              await connectToCallRoom(currentActive.call, currentActive.call.call_type === 'video');
            }
          } else if (TERMINAL_CALL_STATUSES.includes(d.status)) {
            const wasConnected =
              currentActive.status === 'connected' || (currentActive.durationSeconds || 0) > 0;
            activeCallStateRef.current = null;
            audioTones.playCallEndedSound();
            await cleanupMediaSession();
            setActiveCallState(null);

            const isMissedStatus = ['rejected', 'cancelled', 'missed'].includes(d.status);
            const durationSecs = currentActive?.durationSeconds || 0;
            const durationFormatted = isMissedStatus
              ? 'No answer'
              : formatCallDurationText(durationSecs) || 'Call ended';

            updateCallInHistory(currentUser.id, callId, {
              status: d.status,
              isMissed: isMissedStatus,
              ended_at: new Date().toISOString(),
              durationFormatted,
            });

            if (currentActive?.peer) {
              insertCallLogIntoChat({
                callId,
                caller: currentActive.isCaller ? currentUser : currentActive.peer,
                callee: currentActive.isCaller ? currentActive.peer : currentUser,
                callType: currentActive.call.call_type,
                status: d.status,
                isMissed: isMissedStatus,
                durationFormatted,
              }).catch(() => {});

              const summaryStatus: EndedCallSummary['status'] =
                d.status === 'rejected'
                  ? 'rejected'
                  : d.status === 'cancelled'
                    ? 'cancelled'
                    : d.status === 'missed'
                      ? 'missed'
                      : d.status === 'failed'
                        ? 'failed'
                        : wasConnected
                          ? 'ended'
                          : 'missed';

              publishEndedCallSummary({
                callId,
                peer: currentActive.peer,
                callType: currentActive.call.call_type,
                durationSeconds: durationSecs,
                status: summaryStatus,
                endedAt: Date.now(),
              });
            }

            if (wasConnected && d.status === 'ended') {
              admobService.showPostCallInterstitial(callId, true).catch(() => {});
            }
          }
        },
        (err) => {
          if (!auth.currentUser) return;
          handleFirestoreError(err, OperationType.GET, `calls/${callId}`);
        }
      );

      return () => {
        unsub();
      };
    }

    let statusPollInFlight = false;
    let statusBackoffUntil = 0;

    const statusInterval = setInterval(async () => {
      if (statusPollInFlight) return;
      if (Date.now() < statusBackoffUntil) return;
      statusPollInFlight = true;
      try {
        const pollAuthHeaders = await getAuthHeaders().catch(() => ({}));
        const res = await fetch('/api/calls/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...pollAuthHeaders },
          body: JSON.stringify({ callId }),
        });
        if (res.status === 429) {
          statusBackoffUntil = Date.now() + 8_000;
          return;
        }
        if (!res.ok) return;
        const data = await res.json();

        if (data) {
          const currentActive = activeCallStateRef.current;
          if (currentActive && currentActive.call.id === callId) {
            if ((data.status === 'accepted' || data.status === 'connected') && currentActive.status !== 'connected') {
              audioTones.stop();
              audioTones.playConnectedSound();
              if (callTimeoutRef.current) {
                clearTimeout(callTimeoutRef.current);
                callTimeoutRef.current = null;
              }
              if (data.call?.calleeDeviceId) {
                currentActive.call.calleeDeviceId = data.call.calleeDeviceId;
              }
              const nextActive = { ...currentActive, status: 'connected' as const };
              activeCallStateRef.current = nextActive;
              setActiveCallState(nextActive);
              startDurationTimer();
              if (currentUser?.id) {
                updateCallInHistory(currentUser.id, callId, {
                  status: 'accepted',
                  answered_at: new Date().toISOString(),
                  durationFormatted: 'Connected',
                });
              }
              if (isCaller) {
                await connectToCallRoom(currentActive.call, currentActive.call.call_type === 'video');
              }
            } else if (data.exists && TERMINAL_CALL_STATUSES.includes(data.status)) {
              const wasConnected =
                currentActive.status === 'connected' || (currentActive.durationSeconds || 0) > 0;
              activeCallStateRef.current = null;
              audioTones.playCallEndedSound();
              cleanupMediaSession();
              setActiveCallState(null);
              if (currentUser?.id) {
                const isMissedStatus =
                  data.status === 'rejected' || data.status === 'cancelled' || data.status === 'missed';
                const durationSecs = currentActive?.durationSeconds || 0;
                const durationFormatted = isMissedStatus
                  ? 'No answer'
                  : formatCallDurationText(durationSecs) || 'Call ended';

                updateCallInHistory(currentUser.id, callId, {
                  status: data.status,
                  isMissed: isMissedStatus,
                  ended_at: new Date().toISOString(),
                  durationFormatted,
                });

                if (currentActive?.peer) {
                  insertCallLogIntoChat({
                    callId,
                    caller: currentActive.isCaller ? currentUser : currentActive.peer,
                    callee: currentActive.isCaller ? currentActive.peer : currentUser,
                    callType: currentActive.call.call_type,
                    status: data.status,
                    isMissed: isMissedStatus,
                    durationFormatted,
                  }).catch(() => {});

                  const summaryStatus: EndedCallSummary['status'] =
                    data.status === 'rejected'
                      ? 'rejected'
                      : data.status === 'cancelled'
                        ? 'cancelled'
                        : data.status === 'missed'
                          ? 'missed'
                          : wasConnected
                            ? 'ended'
                            : 'missed';

                  publishEndedCallSummary({
                    callId,
                    peer: currentActive.peer,
                    callType: currentActive.call.call_type,
                    durationSeconds: durationSecs,
                    status: summaryStatus,
                    endedAt: Date.now(),
                  });
                }

                if (wasConnected && data.status === 'ended') {
                  admobService.showPostCallInterstitial(callId, true).catch(() => {});
                }
              }
            }
          }
        }
      } catch {
        // ignore
      } finally {
        statusPollInFlight = false;
      }
    }, 1200);

    return () => {
      clearInterval(statusInterval);
    };
  }, [activeCallState?.call?.id, activeCallState?.isCaller, connectToCallRoom, cleanupMediaSession, currentUser, getCallTransport]);

  // Initiate an Outgoing Audio or Video Call
  const startCall = async (peer: Profile, callType: CallType) => {
    if (!currentUser?.id) return;
    setCallError(null);

    const calleeId = peer?.id || (peer as any)?.username;
    if (!calleeId) {
      setCallError('Could not find user to call.');
      return;
    }
    if (calleeId === currentUser.id) {
      setCallError('You cannot start a call with yourself.');
      return;
    }

    const peerProfile: Profile = {
      ...peer,
      id: calleeId,
      username: peer?.username || calleeId,
      display_name: peer?.display_name || peer?.username || 'User',
    };

    const callId = generateCallUUID();
    const roomName = `room_${callId.replace(/-/g, '').substring(0, 16)}`;
    const callerDeviceId = getClientDeviceId();

    try {
      let useApiCallFallback = false;
      if (isFirebaseSessionActive(currentUser.id)) {
        const rel = await confirmOrRepairFriendshipFs(currentUser.id, calleeId, currentUser, peerProfile);
        if (rel.isBlocked) {
          setCallError('Calling is unavailable because one of you has blocked the other.');
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('liveconnect:relation-desync', { detail: { targetUserId: calleeId } }));
          }
          return;
        }
        if (!rel.isFriend) {
          let sqliteConfirmed = false;
          try {
            const authHeaders = await getAuthHeaders();
            const statusRes = await fetch('/api/relations/status', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...authHeaders },
              body: JSON.stringify({ userId: currentUser.id, targetUserId: calleeId }),
            });
            if (statusRes.ok) {
              const statusData = await statusRes.json().catch(() => null);
              if (statusData?.isFriend && !statusData?.isBlocked) {
                sqliteConfirmed = true;
                useApiCallFallback = true;
                if (typeof window !== 'undefined') {
                  window.dispatchEvent(
                    new CustomEvent('liveconnect:friend-accepted', { detail: { userId: calleeId } })
                  );
                }
              }
            }
          } catch {
            // ignore API check error
          }
          if (!sqliteConfirmed) {
            setCallError('Add each other as friends to start calling.');
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('liveconnect:relation-desync', { detail: { targetUserId: calleeId } }));
            }
            return;
          }
        }
      }

      const newCall: Call = {
        id: callId,
        caller_id: currentUser.id,
        callee_id: calleeId,
        callerDeviceId,
        call_type: callType,
        status: 'calling',
        room_name: roomName,
        caller: currentUser,
        started_at: new Date().toISOString(),
        answered_at: null,
        ended_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      let transport: 'firestore' | 'api' =
        isFirebaseSessionActive(currentUser.id) && !useApiCallFallback ? 'firestore' : 'api';
      callTransportRef.current.set(callId, transport);

      setEndedCallSummary(null);
      setActiveCallState({
        call: newCall,
        peer: peerProfile,
        isCaller: true,
        status: 'calling',
        localAudioEnabled: true,
        localVideoEnabled: callType === 'video',
        isFrontCamera: true,
        durationSeconds: 0,
      });

      audioTones.startRingbackTone();

      recordCallInHistory(currentUser.id, {
        ...newCall,
        peer: peerProfile,
        direction: 'outgoing',
        isMissed: false,
        durationFormatted: 'Calling...',
      });

      const dispatchViaApiFallback = async () => {
        transport = 'api';
        callTransportRef.current.set(callId, 'api');
        callBusRef.current?.postMessage({
          type: 'CALL_RINGING',
          call: newCall,
          callerMeta: currentUser,
        });

        if (typeof window !== 'undefined') {
          try {
            localStorage.setItem(
              'liveconnect_cross_tab_call_signal',
              JSON.stringify({
                type: 'CALL_RINGING',
                call: newCall,
                callerMeta: currentUser,
                _t: Date.now(),
              })
            );
          } catch {
            // ignore
          }
        }

        const authHeaders = await getAuthHeaders();
        fetch('/api/calls/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders },
          body: JSON.stringify({
            call: newCall,
            callerMeta: currentUser,
          }),
        })
          .then(async (res) => {
            if (res.status === 403) {
              const errData = await res.json().catch(() => ({}));
              audioTones.stop();
              if (callTimeoutRef.current) {
                clearTimeout(callTimeoutRef.current);
              }
              cleanupMediaSession().catch(() => {});
              setActiveCallState(null);
              setCallError(errData.error || 'Calling is unavailable for this user.');
            }
          })
          .catch(() => {});
      };

      if (transport === 'firestore') {
        const callDocData = {
          id: callId,
          callerId: currentUser.id,
          calleeId,
          callerDeviceId: sanitizeOptionalStr(callerDeviceId, 128),
          callerDisplayName: sanitizeOptionalStr(currentUser.display_name, 80),
          callerUsername: sanitizeOptionalStr(currentUser.username, 32),
          callerAvatarUrl: sanitizeOptionalStr(currentUser.avatar_url, 1024),
          calleeDisplayName: sanitizeOptionalStr(peerProfile.display_name, 80),
          calleeUsername: sanitizeOptionalStr(peerProfile.username, 32),
          calleeAvatarUrl: sanitizeOptionalStr(peerProfile.avatar_url, 1024),
          callType,
          status: 'calling',
          roomName,
        };
        try {
          try {
            await setDoc(doc(db, 'calls', callId), {
              ...callDocData,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } catch (callWriteErr) {
            if (isOfflineOrUnavailableError(callWriteErr)) {
              await restCommitWrites([
                {
                  type: 'set',
                  path: `calls/${callId}`,
                  data: callDocData,
                  serverTimestampFields: ['createdAt', 'updatedAt'],
                },
              ]);
            } else {
              throw callWriteErr;
            }
          }

          void reportTelemetry('call_created', callId);

          // Dispatch incoming call notification
          const notifId = `nc_${generateUUID().replace(/-/g, '').slice(0, 20)}`;
          const callerName = currentUser.display_name || currentUser.username || 'Someone';
          setDoc(doc(db, 'users', calleeId, 'notifications', notifId), {
            id: notifId,
            userId: calleeId,
            actorId: currentUser.id,
            actorDisplayName: sanitizeOptionalStr(currentUser.display_name, 80),
            actorUsername: sanitizeOptionalStr(currentUser.username, 32),
            actorAvatarUrl: sanitizeOptionalStr(currentUser.avatar_url, 1024),
            type: callType === 'video' ? 'call_video' : 'call_audio',
            title: `Incoming ${callType === 'video' ? 'Video' : 'Voice'} Call`,
            message: sanitizeStr(`${callerName} is calling you on LiveConnect.`, 1000),
            referenceId: callId,
            isRead: false,
            createdAt: serverTimestamp(),
          }).catch(() => {});
        } catch (fsErr) {
          console.warn('Firestore call write failed, falling back to API signaling:', fsErr);
          await dispatchViaApiFallback();
        }
      } else {
        await dispatchViaApiFallback();
      }

      acquireLocalMedia(callType === 'video').catch((e) => {
        console.warn('Camera/mic access in background notice:', e);
      });

      if (callTimeoutRef.current) {
        clearTimeout(callTimeoutRef.current);
      }
      callTimeoutRef.current = setTimeout(async () => {
        audioTones.playCallEndedSound();

        if (isFirebaseSessionActive(currentUser.id) && getCallTransport(newCall.id) === 'firestore') {
          await safeUpdateFirestoreCall(newCall.id, {
            status: 'missed',
            endedBy: currentUser.id,
            endedAt: serverTimestamp(),
          });
        } else {
          callBusRef.current?.postMessage({
            type: 'CALL_CANCELLED',
            callId: newCall.id,
          });

          void getAuthHeaders()
            .catch(() => ({}))
            .then((authHeaders) =>
              fetch('/api/calls/action', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...authHeaders },
                body: JSON.stringify({ callId: newCall.id, action: 'cancel' }),
              })
            )
            .catch(() => {});
        }

        updateCallInHistory(currentUser.id, newCall.id, {
          status: 'missed',
          isMissed: true,
          ended_at: new Date().toISOString(),
          durationFormatted: 'No answer',
        });

        insertCallLogIntoChat({
          callId: newCall.id,
          caller: currentUser,
          callee: peer,
          callType: newCall.call_type,
          status: 'missed',
          isMissed: true,
          durationFormatted: 'No answer',
        }).catch(() => {});

        activeCallStateRef.current = null;
        await cleanupMediaSession();
        setActiveCallState(null);
        publishEndedCallSummary({
          callId: newCall.id,
          peer: peerProfile,
          callType: newCall.call_type,
          durationSeconds: 0,
          status: 'missed',
          endedAt: Date.now(),
        });
      }, 45000);
    } catch (err: any) {
      console.error('Call initialization error:', err);
      audioTones.stop();
      setCallError(err.message || 'Could not start call');
      setActiveCallState(null);
    }
  };

  // Accept incoming call
  const acceptCall = async () => {
    if (!incomingCall || !currentUser?.id || isAnsweringRef.current) return;
    const callToAnswer = incomingCall;
    isAnsweringRef.current = true;
    answeredCallIdsRef.current.add(callToAnswer.id);

    setIncomingCall(null);
    incomingCallRef.current = null;
    audioTones.stop();
    notificationService.cancelCallNotifications();

    const peer =
      callToAnswer.caller ||
      ({
        id: callToAnswer.caller_id,
        username: 'Caller',
        display_name: 'Caller',
        avatar_url: null,
        bio: null,
        is_online: true,
        last_seen: new Date().toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      } as Profile);

    const initialActiveState: ActiveCallState = {
      call: callToAnswer,
      peer,
      isCaller: false,
      status: 'connected',
      localAudioEnabled: true,
      localVideoEnabled: callToAnswer.call_type === 'video',
      isFrontCamera: true,
      durationSeconds: 0,
    };
    setEndedCallSummary(null);
    setActiveCallState(initialActiveState);
    activeCallStateRef.current = initialActiveState;
    setConnectionState(ConnectionState.Connecting);
    startDurationTimer();
    setNativeSpeakerphone(true).catch(() => {});

    const calleeDeviceId = getClientDeviceId();
    callToAnswer.calleeDeviceId = calleeDeviceId;

    updateCallInHistory(currentUser.id, callToAnswer.id, {
      status: 'accepted',
      answered_at: new Date().toISOString(),
      durationFormatted: 'Connected',
    });

    if (isFirebaseSessionActive(currentUser.id) && getCallTransport(callToAnswer.id) === 'firestore') {
      await safeUpdateFirestoreCall(callToAnswer.id, {
        status: 'accepted',
        calleeDeviceId: sanitizeOptionalStr(calleeDeviceId, 128),
        answeredAt: serverTimestamp(),
      });
    } else {
      callBusRef.current?.postMessage({
        type: 'CALL_ACCEPTED',
        callId: callToAnswer.id,
      });
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(
            'liveconnect_cross_tab_call_signal',
            JSON.stringify({ type: 'CALL_ACCEPTED', callId: callToAnswer.id, _t: Date.now() })
          );
        } catch {
          // ignore
        }
      }

      void getAuthHeaders()
        .catch(() => ({}))
        .then((authHeaders) =>
          fetch('/api/calls/action', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders },
            body: JSON.stringify({
              callId: callToAnswer.id,
              action: 'accept',
              calleeDeviceId,
            }),
          })
        )
        .catch(() => {});
    }

    try {
      await connectToCallRoom(callToAnswer, callToAnswer.call_type === 'video');
    } catch (err: any) {
      console.error('Failed to answer call:', err);
      setCallError(err.message || 'Error answering call');
      await cleanupMediaSession();
    } finally {
      isAnsweringRef.current = false;
    }
  };

  // Reject incoming call
  const rejectCall = async () => {
    if (!incomingCall) return;
    const callToReject = incomingCall;
    setIncomingCall(null);
    audioTones.stop();
    notificationService.cancelCallNotifications();
    audioTones.playCallEndedSound();

    if (currentUser?.id && isFirebaseSessionActive(currentUser.id) && getCallTransport(callToReject.id) === 'firestore') {
      await safeUpdateFirestoreCall(callToReject.id, {
        status: 'rejected',
        endedBy: currentUser.id,
        endedAt: serverTimestamp(),
      });
    } else {
      callBusRef.current?.postMessage({
        type: 'CALL_REJECTED',
        callId: callToReject.id,
      });
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(
            'liveconnect_cross_tab_call_signal',
            JSON.stringify({ type: 'CALL_REJECTED', callId: callToReject.id, _t: Date.now() })
          );
        } catch {
          // ignore
        }
      }

      void getAuthHeaders()
        .catch(() => ({}))
        .then((authHeaders) =>
          fetch('/api/calls/action', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders },
            body: JSON.stringify({ callId: callToReject.id, action: 'reject' }),
          })
        )
        .catch(() => {});
    }

    if (currentUser?.id) {
      updateCallInHistory(currentUser.id, callToReject.id, {
        status: 'rejected',
        isMissed: true,
        ended_at: new Date().toISOString(),
        durationFormatted: 'No answer',
      });

      if (callToReject.caller) {
        insertCallLogIntoChat({
          callId: callToReject.id,
          caller: callToReject.caller,
          callee: currentUser,
          callType: callToReject.call_type,
          status: 'rejected',
          isMissed: true,
          durationFormatted: 'No answer',
        }).catch(() => {});
      }
    }
  };

  // Cancel outgoing call before it is answered
  const cancelCall = async () => {
    const currentActive = activeCallStateRef.current || activeCallState;
    if (!currentActive) return;
    const callToCancel = currentActive.call;

    activeCallStateRef.current = null;
    setActiveCallState(null);
    audioTones.stop();
    audioTones.playCallEndedSound();

    if (p2pSessionRef.current) {
      p2pSessionRef.current.sendHangup().catch(() => {});
    }

    cleanupMediaSession();

    if (currentActive.peer) {
      publishEndedCallSummary({
        callId: callToCancel.id,
        peer: currentActive.peer,
        callType: callToCancel.call_type,
        durationSeconds: 0,
        status: 'cancelled',
        endedAt: Date.now(),
      });
    }

    if (currentUser?.id && isFirebaseSessionActive(currentUser.id) && getCallTransport(callToCancel.id) === 'firestore') {
      await safeUpdateFirestoreCall(callToCancel.id, {
        status: 'cancelled',
        endedBy: currentUser.id,
        endedAt: serverTimestamp(),
      });
    } else {
      callBusRef.current?.postMessage({
        type: 'CALL_CANCELLED',
        callId: callToCancel.id,
      });
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(
            'liveconnect_cross_tab_call_signal',
            JSON.stringify({ type: 'CALL_CANCELLED', callId: callToCancel.id, _t: Date.now() })
          );
        } catch {
          // ignore
        }
      }

      void getAuthHeaders()
        .catch(() => ({}))
        .then((authHeaders) =>
          fetch('/api/calls/action', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders },
            body: JSON.stringify({ callId: callToCancel.id, action: 'cancel' }),
          })
        )
        .catch(() => {});
    }

    if (currentUser?.id) {
      updateCallInHistory(currentUser.id, callToCancel.id, {
        status: 'cancelled',
        isMissed: true,
        ended_at: new Date().toISOString(),
        durationFormatted: 'No answer',
      });

      if (currentActive?.peer) {
        insertCallLogIntoChat({
          callId: callToCancel.id,
          caller: currentActive.isCaller ? currentUser : currentActive.peer,
          callee: currentActive.isCaller ? currentActive.peer : currentUser,
          callType: callToCancel.call_type,
          status: 'cancelled',
          isMissed: true,
          durationFormatted: 'No answer',
        }).catch(() => {});
      }
    }
  };

  // End an active call
  const endCall = async () => {
    const currentActive = activeCallStateRef.current || activeCallState;
    if (!currentActive) return;
    const callToEnd = currentActive.call;
    const callDuration = currentActive.durationSeconds || 0;
    const isAnswered =
      callDuration > 0 || currentActive.status === 'connected' || connectionState === ConnectionState.Connected;
    const isMissed = !isAnswered;

    activeCallStateRef.current = null;
    setActiveCallState(null);
    audioTones.stop();
    audioTones.playCallEndedSound();

    if (p2pSessionRef.current) {
      p2pSessionRef.current.sendHangup().catch(() => {});
    }

    cleanupMediaSession();

    if (currentActive.peer) {
      publishEndedCallSummary({
        callId: callToEnd.id,
        peer: currentActive.peer,
        callType: callToEnd.call_type,
        durationSeconds: callDuration,
        status: isMissed ? 'missed' : 'ended',
        endedAt: Date.now(),
      });
    }

    if (currentUser?.id && isFirebaseSessionActive(currentUser.id) && getCallTransport(callToEnd.id) === 'firestore') {
      await safeUpdateFirestoreCall(callToEnd.id, {
        status: isMissed ? 'missed' : 'ended',
        endedBy: currentUser.id,
        endedAt: serverTimestamp(),
      });
    } else {
      callBusRef.current?.postMessage({
        type: 'CALL_ENDED',
        callId: callToEnd.id,
        duration: callDuration,
      });
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(
            'liveconnect_cross_tab_call_signal',
            JSON.stringify({ type: 'CALL_ENDED', callId: callToEnd.id, duration: callDuration, _t: Date.now() })
          );
        } catch {
          // ignore
        }
      }

      void getAuthHeaders()
        .catch(() => ({}))
        .then((authHeaders) =>
          fetch('/api/calls/action', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders },
            body: JSON.stringify({ callId: callToEnd.id, action: 'end' }),
          })
        )
        .catch(() => {});
    }

    if (currentUser?.id) {
      const durationFormatted = isAnswered ? formatCallDurationText(callDuration) || 'Ended' : 'No answer';

      updateCallInHistory(currentUser.id, callToEnd.id, {
        status: isMissed ? 'missed' : 'ended',
        isMissed,
        ended_at: new Date().toISOString(),
        durationFormatted,
      });

      if (currentActive?.peer) {
        insertCallLogIntoChat({
          callId: callToEnd.id,
          caller: currentActive.isCaller ? currentUser : currentActive.peer,
          callee: currentActive.isCaller ? currentActive.peer : currentUser,
          callType: callToEnd.call_type,
          status: isMissed ? 'missed' : 'ended',
          isMissed,
          durationFormatted,
        }).catch(() => {});
      }
    }

    if (isAnswered) {
      admobService.showPostCallInterstitial(callToEnd.id, true).catch(() => {});
    }
  };

  // Toggle local audio / microphone
  const toggleMicrophone = async () => {
    const currentState = activeCallStateRef.current?.localAudioEnabled ?? activeCallState?.localAudioEnabled ?? true;
    const newState = !currentState;

    if (localStreamRef.current) {
      localStreamRef.current.getAudioTracks().forEach((track) => {
        track.enabled = newState;
      });
    }

    if (p2pSessionRef.current) {
      p2pSessionRef.current.setAudioEnabled(newState);
    }

    setActiveCallState((prev) => (prev ? { ...prev, localAudioEnabled: newState } : null));
  };

  // Toggle local video / camera
  const toggleCamera = async () => {
    const currentState = activeCallStateRef.current?.localVideoEnabled ?? activeCallState?.localVideoEnabled ?? true;
    const newState = !currentState;

    if (localStreamRef.current) {
      localStreamRef.current.getVideoTracks().forEach((track) => {
        track.enabled = newState;
      });
    }

    if (p2pSessionRef.current) {
      p2pSessionRef.current.setVideoEnabled(newState);
    }

    setActiveCallState((prev) => (prev ? { ...prev, localVideoEnabled: newState } : null));
  };

  // Switch camera front/back
  const switchCamera = async () => {
    if (!activeCallState?.localVideoEnabled || !localStreamRef.current) return;

    try {
      const isFront = activeCallState.isFrontCamera ?? true;
      const newFacingMode = isFront ? 'environment' : 'user';

      localStreamRef.current.getVideoTracks().forEach((track) => track.stop());

      let newStream: MediaStream;
      try {
        newStream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: newFacingMode,
            width: { ideal: 1920, min: 1280 },
            height: { ideal: 1080, min: 720 },
            frameRate: { ideal: 30, min: 24, max: 60 },
          },
        });
      } catch {
        newStream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: newFacingMode, width: { ideal: 1280 }, height: { ideal: 720 } },
        });
      }

      const newVideoTrack = newStream.getVideoTracks()[0];
      if (newVideoTrack) {
        const oldTrack = localStreamRef.current.getVideoTracks()[0];
        if (oldTrack) {
          localStreamRef.current.removeTrack(oldTrack);
        }
        localStreamRef.current.addTrack(newVideoTrack);
        setLocalStreamVersion((v) => v + 1);

        if (localVideoRef.current) {
          localVideoRef.current.muted = true;
          localVideoRef.current.defaultMuted = true;
          localVideoRef.current.srcObject = new MediaStream([newVideoTrack]);
          localVideoRef.current.play().catch(() => {});
        }

        if (p2pSessionRef.current) {
          await p2pSessionRef.current.replaceVideoTrack(newVideoTrack);
        }

        setActiveCallState((prev) => (prev ? { ...prev, isFrontCamera: !isFront } : null));
      }
    } catch (err) {
      console.warn('Could not flip camera device:', err);
    }
  };

  useEffect(() => {
    if (
      activeCallState &&
      activeCallState.call.call_type === 'video' &&
      localStreamRef.current
    ) {
      attachLocalStreamToVideoEl(localStreamRef.current);
    }
  }, [
    activeCallState?.call.id,
    activeCallState?.call.call_type,
    activeCallState?.localVideoEnabled,
    localStreamVersion,
    attachLocalStreamToVideoEl,
  ]);

  useEffect(() => {
    if (!activeCallState) return;
    const stream = remoteStreamRef.current || p2pSessionRef.current?.remoteStream;
    if (!stream) return;
    attachRemoteStreamToElements(stream, activeCallState.call.call_type === 'video');
  }, [
    activeCallState?.call.id,
    activeCallState?.status,
    connectionState,
    remoteStreamVersion,
    attachRemoteStreamToElements,
  ]);

  return {
    incomingCall,
    activeCallState,
    endedCallSummary,
    connectionState,
    callError,
    localStreamVersion,
    remoteStreamVersion,
    hasRemoteVideo,
    remoteAudioLevel,
    localVideoRef,
    remoteVideoRef,
    remoteAudioRef,
    startCall,
    acceptCall,
    rejectCall,
    cancelCall,
    endCall,
    dismissEndedCall,
    toggleMicrophone,
    toggleCamera,
    switchCamera,
    clearCallError: () => setCallError(null),
  };
}
