import React, { useState, useEffect } from 'react';
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  PhoneOff,
  SwitchCamera,
  ShieldCheck,
  Sparkles,
  Volume2,
  Volume1,
} from 'lucide-react';
import { ActiveCallState, ConnectionState } from '@/src/types';
import { cn, formatDuration, getAvatarColor, getInitials } from '@/src/lib/utils';
import { NetworkQualityIndicator } from './NetworkQualityIndicator';
import { useLanguage } from '@/src/lib/LanguageContext';
import { resolveServerUrl } from '@/src/lib/apiBaseUrl';
import { setNativeSpeakerphone, resetNativeAudioMode } from '@/src/lib/audioRoute';

interface VideoCallScreenProps {
  activeCallState?: ActiveCallState;
  callState?: ActiveCallState;
  connectionState: ConnectionState;
  localVideoRef: React.RefObject<HTMLVideoElement | null>;
  remoteVideoRef: React.RefObject<HTMLVideoElement | null>;
  remoteAudioRef: React.RefObject<HTMLAudioElement | null>;
  localStreamVersion?: number;
  remoteStreamVersion?: number;
  hasRemoteVideo?: boolean;
  onToggleMicrophone?: () => void;
  onToggleMic?: () => void;
  onToggleCamera: () => void;
  onSwitchCamera: () => void;
  onEndCall: () => void;
}

export const VideoCallScreen: React.FC<VideoCallScreenProps> = ({
  activeCallState,
  callState,
  connectionState,
  localVideoRef,
  remoteVideoRef,
  remoteAudioRef,
  localStreamVersion = 0,
  remoteStreamVersion = 0,
  hasRemoteVideo = false,
  onToggleMicrophone,
  onToggleMic,
  onToggleCamera,
  onSwitchCamera,
  onEndCall,
}) => {
  const { t } = useLanguage();
  const currentCallState = activeCallState || callState;
  const toggleMic = onToggleMicrophone || onToggleMic || (() => {});

  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [isSpeakerOn, setIsSpeakerOn] = useState<boolean>(true);
  const [remoteFrameReady, setRemoteFrameReady] = useState<boolean>(false);

  const status = currentCallState?.status;
  const localVideoEnabled = currentCallState?.localVideoEnabled ?? true;

  // Reset frame ready state when call changes
  useEffect(() => {
    setRemoteFrameReady(false);
  }, [currentCallState?.call?.id]);

  // Configure native Android speakerphone & voice communication mode during video calls
  useEffect(() => {
    if (!currentCallState) return;
    setNativeSpeakerphone(isSpeakerOn).catch(() => {});
  }, [currentCallState?.call?.id, isSpeakerOn]);

  useEffect(() => {
    return () => {
      resetNativeAudioMode().catch(() => {});
    };
  }, []);

  // Ensure local/remote video and audio elements stay muted properly and autoplay reliably
  useEffect(() => {
    if (!currentCallState) return;

    const localEl = localVideoRef?.current;
    if (localEl) {
      localEl.muted = true;
      localEl.defaultMuted = true;
      if (localEl.srcObject) {
        localEl.play().catch(() => {});
      }
    }

    const remoteVidEl = remoteVideoRef?.current;
    const rawStream = (window as any).__liveconnect_active_remote_stream as MediaStream | undefined;
    if (remoteVidEl) {
      remoteVidEl.muted = true;
      remoteVidEl.defaultMuted = true;
      if (rawStream) {
        const videoTracks = rawStream.getVideoTracks();
        if (videoTracks.length > 0) {
          const currSrc = remoteVidEl.srcObject as MediaStream | null;
          if (!currSrc || currSrc.getVideoTracks()[0]?.id !== videoTracks[0].id) {
            remoteVidEl.srcObject = new MediaStream(videoTracks);
          }
        }
      }
      if (remoteVidEl.srcObject) {
        remoteVidEl
          .play()
          .then(() => {
            if (remoteVidEl.videoWidth > 0) {
              setRemoteFrameReady(true);
            }
          })
          .catch(() => {});
      }
    }

    const audioEl = remoteAudioRef?.current;
    if (audioEl) {
      if (rawStream) {
        const audioTracks = rawStream.getAudioTracks();
        if (audioTracks.length > 0) {
          const currSrc = audioEl.srcObject as MediaStream | null;
          if (!currSrc || currSrc.getAudioTracks()[0]?.id !== audioTracks[0].id) {
            audioEl.srcObject = new MediaStream(audioTracks);
          }
        }
      }
      if (audioEl.srcObject) {
        audioEl.muted = false;
        audioEl.volume = 1.0;
        audioEl.play().catch(() => {});
      }
    }
  }, [
    currentCallState?.call?.id,
    localVideoRef,
    remoteVideoRef,
    remoteAudioRef,
    localVideoEnabled,
    localStreamVersion,
    remoteStreamVersion,
    status,
    connectionState,
  ]);

  if (!currentCallState) return null;

  const {
    peer,
    localAudioEnabled,
    durationSeconds,
    isCaller,
    isFrontCamera = true,
  } = currentCallState;

  const handleContainerClick = () => {
    const audioEl = remoteAudioRef?.current;
    if (audioEl && audioEl.paused && audioEl.srcObject) {
      audioEl.muted = false;
      audioEl.volume = 1.0;
      audioEl.play().catch(() => {});
    }
    const remoteVidEl = remoteVideoRef?.current;
    if (remoteVidEl && remoteVidEl.paused && remoteVidEl.srcObject) {
      remoteVidEl.muted = true;
      remoteVidEl.defaultMuted = true;
      remoteVidEl.play().catch(() => {});
    }
    const localVidEl = localVideoRef?.current;
    if (localVidEl && localVidEl.paused && localVidEl.srcObject) {
      localVidEl.muted = true;
      localVidEl.defaultMuted = true;
      localVidEl.play().catch(() => {});
    }
  };

  const showFeedback = (text: string) => {
    setActionFeedback(text);
    setTimeout(() => {
      setActionFeedback((curr) => (curr === text ? null : curr));
    }, 1800);
  };

  const toggleSpeaker = () => {
    const nextState = !isSpeakerOn;
    setIsSpeakerOn(nextState);
    setNativeSpeakerphone(nextState).catch(() => {});
    showFeedback(nextState ? 'Loudspeaker' : 'Earpiece Mode');
  };

  const isCallAccepted = status === 'connected';
  const isIceConnected = connectionState === ConnectionState.Connected;
  const showRemoteVideo = hasRemoteVideo && remoteFrameReady;
  const displayName = peer?.display_name || peer?.username || 'User';
  const avatarUrl = peer?.avatar_url;

  return (
    <div
      onClick={handleContainerClick}
      className="fixed inset-0 z-50 bg-black flex flex-col justify-between text-white overflow-hidden select-none animate-in fade-in"
    >
      <NetworkQualityIndicator quality={currentCallState.networkQuality} />

      {/* Dedicated clean audio element to playback peer audio without distortion or echo */}
      <audio
        ref={remoteAudioRef}
        autoPlay
        playsInline
        onLoadedMetadata={() => {
          const el = remoteAudioRef?.current;
          if (el) {
            el.muted = false;
            el.volume = 1.0;
            el.play().catch(() => {});
          }
        }}
        onCanPlay={() => {
          const el = remoteAudioRef?.current;
          if (el && el.paused) {
            el.muted = false;
            el.volume = 1.0;
            el.play().catch(() => {});
          }
        }}
      />

      {/* Main Remote Video Viewport */}
      <div className="relative flex-1 w-full h-full bg-neutral-950 flex items-center justify-center overflow-hidden">
        {/* Remote Video Element (muted programmatically so remote audio plays once via audio element) */}
        <video
          ref={remoteVideoRef}
          autoPlay
          playsInline
          muted
          onLoadedMetadata={() => {
            const el = remoteVideoRef?.current;
            if (el) {
              el.muted = true;
              el.defaultMuted = true;
              el.play().catch(() => {});
              if (el.videoWidth > 0) setRemoteFrameReady(true);
            }
          }}
          onLoadedData={() => {
            const el = remoteVideoRef?.current;
            if (el && el.videoWidth > 0) setRemoteFrameReady(true);
          }}
          onPlaying={() => setRemoteFrameReady(true)}
          className="w-full h-full object-cover"
        />

        {/* Fallback avatar overlay until actual remote video frames begin rendering */}
        {!showRemoteVideo && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-neutral-900/90 backdrop-blur-md z-10 pointer-events-none">
            <div className="relative mb-6">
              <div className="absolute -inset-4 rounded-full bg-blue-500/20 animate-ping" />
              {avatarUrl ? (
                <img
                  src={resolveServerUrl(avatarUrl)}
                  alt={displayName}
                  className="w-28 h-28 rounded-full object-cover border-4 border-neutral-800 shadow-2xl relative z-10"
                />
              ) : (
                <div
                  className={cn(
                    'w-28 h-28 rounded-full flex items-center justify-center font-bold text-3xl shadow-2xl border-4 border-neutral-800 relative z-10',
                    getAvatarColor(peer.id)
                  )}
                >
                  {getInitials(displayName)}
                </div>
              )}
            </div>

            <h3 className="text-2xl font-bold mb-1">{displayName}</h3>
            <p className="text-sm text-neutral-400 font-mono">
              {isIceConnected
                ? 'Waiting for video...'
                : isCallAccepted
                ? `Connecting Video... • ${formatDuration(durationSeconds)}`
                : isCaller
                ? 'Calling...'
                : 'Connecting HD Video Call...'}
            </p>
          </div>
        )}

        {/* Floating Local Picture-in-Picture Video */}
        <div className="absolute top-4 end-4 z-20 w-32 h-44 sm:w-44 sm:h-60 rounded-2xl overflow-hidden border-2 border-white/20 shadow-2xl bg-neutral-900 group">
          <video
            ref={localVideoRef}
            autoPlay
            playsInline
            muted
            onLoadedMetadata={() => {
              const el = localVideoRef?.current;
              if (el) {
                el.muted = true;
                el.defaultMuted = true;
                el.play().catch(() => {});
              }
            }}
            className={cn(
              'w-full h-full object-cover',
              isFrontCamera && '-scale-x-100',
              !localVideoEnabled && 'hidden'
            )}
          />

          {!localVideoEnabled && (
            <div className="w-full h-full flex flex-col items-center justify-center bg-neutral-800 text-neutral-400 p-2 text-center">
              <VideoOff className="w-6 h-6 mb-1 opacity-50 text-red-400" />
              <span className="text-[10px] font-semibold text-neutral-300">Camera Off</span>
            </div>
          )}

          <div className="absolute bottom-1.5 start-2 px-1.5 py-0.5 rounded bg-black/60 backdrop-blur-sm text-[10px] font-medium text-white flex items-center gap-1">
            <span>You</span>
            {!localAudioEnabled && <MicOff className="w-2.5 h-2.5 text-red-400" />}
          </div>
        </div>

        {/* Floating Feedback Toast */}
        {actionFeedback && (
          <div className="absolute top-20 left-1/2 -translate-x-1/2 z-30 px-4 py-2 rounded-full bg-black/70 backdrop-blur-md border border-white/20 text-xs font-semibold text-white shadow-xl animate-in fade-in slide-in-from-top-2 duration-150">
            {actionFeedback}
          </div>
        )}

        {/* Top Info Bar */}
        <div className="absolute top-4 start-4 z-20 flex flex-col gap-1.5">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-black/50 backdrop-blur-md border border-white/10 text-xs font-semibold">
              <span
                className={cn(
                  'w-2 h-2 rounded-full',
                  isIceConnected ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400 animate-ping'
                )}
              />
              <span>{displayName}</span>
              <span className="text-neutral-400">•</span>
              <span className="font-mono">{formatDuration(durationSeconds)}</span>
            </div>

            <div className="hidden sm:flex items-center gap-1.5 text-[11px] px-2.5 py-1 rounded-full bg-blue-600/30 border border-blue-500/30 backdrop-blur-md text-blue-200 font-semibold shadow-sm">
              <Sparkles className="w-3 h-3 text-blue-300" />
              <span>HD Video</span>
            </div>

            <div className="hidden sm:flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-full bg-black/40 backdrop-blur-md text-neutral-300">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              <span>Encrypted</span>
            </div>
          </div>
        </div>
      </div>

      {/* Floating Bottom Control Bar */}
      <div className="p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] bg-gradient-to-t from-black/90 via-black/50 to-transparent flex items-center justify-center gap-3 sm:gap-4 z-30">
        {/* Toggle Microphone */}
        <button
          onClick={() => {
            toggleMic();
            showFeedback(localAudioEnabled ? 'Microphone Muted' : 'Microphone Unmuted');
          }}
          title={localAudioEnabled ? t('action.mute') : t('action.unmute')}
          className={cn(
            'w-13 h-13 rounded-full flex items-center justify-center transition-all hover:scale-105 active:scale-95 shadow-lg',
            localAudioEnabled
              ? 'bg-white/20 hover:bg-white/30 text-white backdrop-blur-md border border-white/10'
              : 'bg-red-600 text-white shadow-red-600/30'
          )}
        >
          {localAudioEnabled ? <Mic className="w-5 h-5" /> : <MicOff className="w-5 h-5" />}
        </button>

        {/* Toggle Camera */}
        <button
          onClick={() => {
            onToggleCamera();
            showFeedback(localVideoEnabled ? 'Camera Off' : 'Camera On');
          }}
          title={localVideoEnabled ? 'Turn Off Camera' : 'Turn On Camera'}
          className={cn(
            'w-13 h-13 rounded-full flex items-center justify-center transition-all hover:scale-105 active:scale-95 shadow-lg',
            localVideoEnabled
              ? 'bg-white/20 hover:bg-white/30 text-white backdrop-blur-md border border-white/10'
              : 'bg-red-600 text-white shadow-red-600/30'
          )}
        >
          {localVideoEnabled ? <Video className="w-5 h-5" /> : <VideoOff className="w-5 h-5" />}
        </button>

        {/* Switch Camera */}
        <button
          onClick={() => {
            onSwitchCamera();
            showFeedback('Camera Flipped');
          }}
          title={t('action.switchCamera')}
          className="w-13 h-13 rounded-full bg-white/20 hover:bg-white/30 text-white backdrop-blur-md border border-white/10 flex items-center justify-center transition-all hover:scale-105 active:scale-95 shadow-lg"
        >
          <SwitchCamera className="w-5 h-5" />
        </button>

        {/* Speaker Toggle */}
        <button
          onClick={toggleSpeaker}
          title={isSpeakerOn ? 'Switch to Earpiece' : 'Switch to Speaker'}
          className={cn(
            'w-13 h-13 rounded-full flex items-center justify-center transition-all hover:scale-105 active:scale-95 shadow-lg',
            isSpeakerOn
              ? 'bg-white/20 hover:bg-white/30 text-emerald-300 backdrop-blur-md border border-white/10'
              : 'bg-white/10 hover:bg-white/20 text-neutral-300 backdrop-blur-md border border-white/10'
          )}
        >
          {isSpeakerOn ? <Volume2 className="w-5 h-5" /> : <Volume1 className="w-5 h-5" />}
        </button>

        {/* End Call Button */}
        <button
          onClick={() => {
            resetNativeAudioMode().catch(() => {});
            onEndCall();
          }}
          title={t('action.endCall')}
          className="w-16 h-16 rounded-full bg-red-600 hover:bg-red-700 text-white flex items-center justify-center shadow-lg shadow-red-600/40 transition-all hover:scale-110 active:scale-95 ms-1"
        >
          <PhoneOff className="w-7 h-7" />
        </button>
      </div>
    </div>
  );
};
