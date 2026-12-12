import { memo, useEffect, useRef, useState } from 'react';
import { Hand, MicOff, Monitor, Pin, PinOff, ShieldCheck, Volume2 } from 'lucide-react';
import type { Participant } from '../types/meeting';
import { useAudioLevel } from '../hooks/useAudioLevel';
import { getInitials } from '../utils/roomCode';

interface ParticipantTileProps {
  participant: Participant;
  stream: MediaStream | null;
  isLocal: boolean;
  isMirrored: boolean;
  isPinned: boolean;
  isHost?: boolean;
  canAdminMute?: boolean;
  onAdminMute?: (id: string) => void;
  onTogglePin: (id: string) => void;
  audioOutputDeviceId?: string;
  compact?: boolean;
}

const AudioBars = memo(function AudioBars({
  level,
  isSpeaking,
}: {
  level: number;
  isSpeaking: boolean;
}) {
  return (
    <div
      className="flex items-end gap-0.5 h-3.5 px-1"
      aria-label={isSpeaking ? 'Falando' : 'Microfone ativo'}
    >
      {[0.25, 0.5, 0.75].map((thresh, i) => (
        <span
          key={i}
          className={`w-0.5 rounded-full ${level >= thresh ? 'bg-blue-400' : 'bg-white/35'}`}
          style={{ height: `${(i + 1) * 4}px` }}
        />
      ))}
    </div>
  );
});

export const ParticipantTile = memo(function ParticipantTile({
  participant,
  stream,
  isLocal,
  isMirrored,
  isPinned,
  isHost = false,
  canAdminMute = false,
  onAdminMute,
  onTogglePin,
  audioOutputDeviceId,
  compact = false,
}: ParticipantTileProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const { isSpeaking, level } = useAudioLevel(stream, participant.isMuted);
  const [audioBlocked, setAudioBlocked] = useState(false);

  const hasVideoTrack = Boolean(
    stream && stream.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled),
  );
  const showVideo = hasVideoTrack && (!participant.isCameraOff || participant.isScreenSharing);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (stream) {
      if (el.srcObject !== stream) {
        el.srcObject = stream;
      }
      el.muted = isLocal;
      void el
        .play()
        .then(() => {
          setAudioBlocked(false);
        })
        .catch(() => {
          if (!isLocal) {
            el.muted = true;
            setAudioBlocked(true);
            void el.play().catch(() => {});
          }
        });
      if (
        !isLocal &&
        audioOutputDeviceId &&
        'setSinkId' in el &&
        typeof (el as HTMLMediaElement & { setSinkId?: (id: string) => Promise<void> }).setSinkId ===
          'function'
      ) {
        void (el as HTMLMediaElement & { setSinkId: (id: string) => Promise<void> })
          .setSinkId(audioOutputDeviceId)
          .catch(() => {});
      }
    } else if (el.srcObject !== null) {
      el.srcObject = null;
      setAudioBlocked(false);
    }
  }, [audioOutputDeviceId, isLocal, stream]);

  useEffect(() => {
    if (!audioBlocked || isLocal) return;
    const unlock = () => {
      const el = videoRef.current;
      if (!el) return;
      el.muted = false;
      void el
        .play()
        .then(() => setAudioBlocked(false))
        .catch(() => {});
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('touchstart', unlock, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('touchstart', unlock);
    };
  }, [audioBlocked, isLocal]);

  return (
    <div
      className={`group relative w-full h-full rounded-2xl overflow-hidden bg-slate-900 border ${
        isSpeaking
          ? 'border-blue-500 ring-2 ring-blue-500/70'
          : 'border-slate-800 hover:border-slate-700'
      }`}
    >
      {/* Keep audio element mounted via video tag even when camera is off so remote audio plays */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={isLocal}
        className={`w-full h-full ${
          participant.isScreenSharing ? 'object-contain bg-slate-950' : 'object-cover'
        } ${isLocal && isMirrored && !participant.isScreenSharing ? '-scale-x-100' : ''} ${
          showVideo ? 'opacity-100' : 'opacity-0 pointer-events-none absolute inset-0'
        }`}
      />

      {!showVideo && (
        <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-b from-slate-800/80 to-slate-900 p-4">
          <div
            className={`${
              compact ? 'w-12 h-12 text-base' : 'w-20 h-20 text-2xl'
            } rounded-full flex items-center justify-center font-display font-bold text-white shadow-sm ${
              isSpeaking ? 'ring-4 ring-blue-500/40' : ''
            }`}
            style={{ backgroundColor: participant.avatarColor }}
          >
            {getInitials(participant.name)}
          </div>
        </div>
      )}

      {audioBlocked && !isLocal && (
        <button
          type="button"
          onClick={() => {
            const el = videoRef.current;
            if (!el) return;
            el.muted = false;
            void el
              .play()
              .then(() => setAudioBlocked(false))
              .catch(() => {});
          }}
          className="absolute top-3 left-3 z-10 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow cursor-pointer"
        >
          <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Liberar áudio</span>
        </button>
      )}

      {/* Top Left Hand Raised Indicator */}
      {participant.handRaised && (
        <div
          className={`absolute ${
            audioBlocked && !isLocal ? 'top-11' : 'top-3'
          } left-3 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500 text-slate-950 text-xs font-semibold shadow-sm`}
        >
          <Hand className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Mão levantada</span>
        </div>
      )}

      {/* Top Right Actions: Admin Mute & Pin */}
      <div className="absolute top-3 right-3 flex items-center gap-1.5">
        {canAdminMute && onAdminMute && (
          <button
            type="button"
            onClick={() => onAdminMute(participant.id)}
            aria-label={`Desligar microfone de ${participant.name}`}
            title={`Desligar microfone de ${participant.name}`}
            className="w-8 h-8 rounded-lg flex items-center justify-center bg-black/65 hover:bg-red-600 text-white opacity-95 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 transition-all cursor-pointer"
          >
            <MicOff className="w-4 h-4" />
          </button>
        )}

        <button
          type="button"
          onClick={() => onTogglePin(participant.id)}
          aria-label={isPinned ? 'Desafixar participante' : 'Fixar participante'}
          title={isPinned ? 'Desafixar da tela principal' : 'Fixar na tela principal'}
          className={`w-8 h-8 rounded-lg flex items-center justify-center transition-opacity cursor-pointer ${
            isPinned
              ? 'bg-blue-600 text-white opacity-100'
              : 'bg-black/60 text-white opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-black/80'
          }`}
        >
          {isPinned ? <PinOff className="w-4 h-4" /> : <Pin className="w-4 h-4" />}
        </button>
      </div>

      {/* Bottom Contrast Scrim + Identity & Mic State */}
      <div className="absolute inset-x-0 bottom-0 px-3.5 py-2.5 bg-gradient-to-t from-black/85 via-black/45 to-transparent flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {participant.isScreenSharing && (
            <Monitor className="w-3.5 h-3.5 text-blue-400 shrink-0" aria-hidden="true" />
          )}
          {isHost && (
            <ShieldCheck
              className="w-3.5 h-3.5 text-blue-400 shrink-0"
              aria-label="Administrador da sala"
            />
          )}
          <span className="text-xs sm:text-sm font-medium text-white truncate">
            {participant.name}
            {isLocal ? ' (Você)' : ''}
            {isHost ? ' · Adm' : ''}
            {participant.isScreenSharing ? ' · Apresentando' : ''}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {participant.isMuted ? (
            <span
              className="w-6 h-6 rounded-full bg-red-600/90 text-white flex items-center justify-center"
              title="Microfone desativado"
            >
              <MicOff className="w-3.5 h-3.5" aria-hidden="true" />
            </span>
          ) : (
            <AudioBars level={level} isSpeaking={isSpeaking} />
          )}
        </div>
      </div>
    </div>
  );
});
