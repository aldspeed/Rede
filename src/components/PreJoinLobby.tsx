import { memo, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  Mic,
  MicOff,
  RefreshCw,
  SwitchCamera,
  Video,
  VideoOff,
  Users,
} from 'lucide-react';
import type { RoomSummary } from '../types/meeting';
import type { MediaDeviceLists } from '../hooks/useMediaDevices';
import { useAudioLevel } from '../hooks/useAudioLevel';
import { buildShareUrl, getInitials } from '../utils/roomCode';
import { BrandLogo } from './BrandLogo';

const MicLevelMeter = memo(function MicLevelMeter({
  stream,
  isMuted,
}: {
  stream: MediaStream | null;
  isMuted: boolean;
}) {
  const { level: audioLevel } = useAudioLevel(stream, isMuted);
  const hasLiveAudio = Boolean(stream?.getAudioTracks().some((t) => t.readyState === 'live'));

  return (
    <div className="flex items-center gap-2.5 min-w-0">
      <div className="flex items-end gap-0.5 h-4" aria-label="Nível do microfone">
        {[0.25, 0.5, 0.75, 1].map((threshold, idx) => (
          <span
            key={idx}
            className={`w-1 rounded-full ${
              hasLiveAudio && !isMuted && audioLevel >= threshold ? 'bg-blue-400' : 'bg-white/25'
            }`}
            style={{ height: `${(idx + 1) * 4}px` }}
          />
        ))}
      </div>
      <span className="text-xs text-slate-200 truncate">
        {!hasLiveAudio
          ? 'Microfone indisponível — toque para ativar'
          : isMuted
            ? 'Microfone desativado'
            : 'Microfone ativo'}
      </span>
    </div>
  );
});

interface PreJoinLobbyProps {
  roomCode: string;
  displayName: string;
  onDisplayNameChange: (name: string) => void;
  avatarColor: string;
  localStream: MediaStream | null;
  isMuted: boolean;
  isCameraOff: boolean;
  isMirrorEnabled: boolean;
  mediaError: string | null;
  isLoadingMedia: boolean;
  devices: MediaDeviceLists;
  selectedAudioInput: string;
  selectedVideoInput: string;
  onToggleMute: () => void;
  onToggleCamera: () => void;
  onSwitchFacingMode: () => void;
  onSelectAudioInput: (deviceId: string) => void;
  onSelectVideoInput: (deviceId: string) => void;
  onRetryMedia: () => void;
  onJoinCall: () => void;
  onBack: () => void;
}

export function PreJoinLobby({
  roomCode,
  displayName,
  onDisplayNameChange,
  avatarColor,
  localStream,
  isMuted,
  isCameraOff,
  isMirrorEnabled,
  mediaError,
  isLoadingMedia,
  devices,
  selectedAudioInput,
  selectedVideoInput,
  onToggleMute,
  onToggleCamera,
  onSwitchFacingMode,
  onSelectAudioInput,
  onSelectVideoInput,
  onRetryMedia,
  onJoinCall,
  onBack,
}: PreJoinLobbyProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [roomSummary, setRoomSummary] = useState<RoomSummary | null>(null);
  const [copied, setCopied] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (localStream && !isCameraOff) {
      if (el.srcObject !== localStream) {
        el.srcObject = localStream;
      }
      void el.play().catch(() => {});
    } else if (el.srcObject !== null) {
      el.srcObject = null;
    }
  }, [localStream, isCameraOff]);

  useEffect(() => {
    let active = true;
    const fetchSummary = async () => {
      try {
        const res = await fetch(`/api/rooms/${encodeURIComponent(roomCode)}`);
        if (!res.ok) return;
        const data = (await res.json()) as RoomSummary;
        if (active) setRoomSummary(data);
      } catch {
        // ignore network hiccup
      }
    };
    void fetchSummary();
    const quickFollowUp = window.setTimeout(fetchSummary, 600);
    const interval = window.setInterval(fetchSummary, 3000);
    return () => {
      active = false;
      window.clearTimeout(quickFollowUp);
      window.clearInterval(interval);
    };
  }, [roomCode]);

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(buildShareUrl(roomCode));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) {
      setNameError('Digite seu nome para aparecer aos outros participantes.');
      return;
    }
    setNameError(null);
    onJoinCall();
  };

  const hasLiveVideo = Boolean(
    localStream &&
      !isCameraOff &&
      localStream.getVideoTracks().some((t) => t.readyState === 'live' && t.enabled),
  );

  return (
    <div className="min-h-dvh bg-slate-50 text-slate-900 flex flex-col">
      {/* Top Bar */}
      <header className="border-b border-slate-200 bg-white">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between gap-6">
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              <span>Início</span>
            </button>
            <span className="text-slate-300" aria-hidden="true">
              /
            </span>
            <span className="inline-flex items-center gap-2 font-display text-base font-bold text-slate-900 whitespace-nowrap">
              <BrandLogo size={32} />
              <span>Rede de Discipulos</span>
            </span>
          </div>

          <div className="flex items-center gap-3">
            <span className="hidden sm:inline text-xs text-slate-500">Sala</span>
            <span className="font-mono text-sm font-medium text-slate-900">{roomCode}</span>
            <button
              type="button"
              onClick={handleCopyLink}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                  <span>Link copiado</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Copiar link</span>
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Main Pre-Join Area */}
      <main className="flex-1 flex items-center justify-center px-6 py-10">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          {/* Video Preview & Device Selectors */}
          <div className="lg:col-span-7 flex flex-col gap-4">
            <div className="relative aspect-video w-full rounded-2xl overflow-hidden bg-slate-900 border border-slate-800">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className={`w-full h-full object-cover ${isMirrorEnabled ? '-scale-x-100' : ''} ${
                  hasLiveVideo ? 'opacity-100' : 'opacity-0 pointer-events-none absolute inset-0'
                }`}
              />

              {!hasLiveVideo && (
                <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center bg-slate-900">
                  <div
                    className="w-20 h-20 rounded-full flex items-center justify-center text-white font-display text-2xl font-bold mb-3"
                    style={{ backgroundColor: avatarColor }}
                  >
                    {getInitials(displayName || 'Você')}
                  </div>
                  <p className="text-sm font-medium text-slate-200">
                    {isLoadingMedia
                      ? 'Preparando câmera e microfone...'
                      : 'Câmera desligada'}
                  </p>
                </div>
              )}

              {/* Bottom Scrim & Quick Media Controls */}
              <div className="absolute inset-x-0 bottom-0 p-4 bg-gradient-to-t from-black/80 via-black/40 to-transparent flex items-center justify-between gap-4">
                <MicLevelMeter stream={localStream} isMuted={isMuted} />

                {/* Toggle Buttons */}
                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={onToggleMute}
                    aria-label={isMuted ? 'Ativar microfone' : 'Desativar microfone'}
                    className={`w-11 h-11 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                      isMuted
                        ? 'bg-red-600 hover:bg-red-700 text-white'
                        : 'bg-slate-800/90 hover:bg-slate-700 text-white border border-white/15'
                    }`}
                  >
                    {isMuted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
                  </button>

                  <button
                    type="button"
                    onClick={onToggleCamera}
                    aria-label={isCameraOff ? 'Ligar câmera' : 'Desligar câmera'}
                    className={`w-11 h-11 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                      isCameraOff
                        ? 'bg-red-600 hover:bg-red-700 text-white'
                        : 'bg-slate-800/90 hover:bg-slate-700 text-white border border-white/15'
                    }`}
                  >
                    {isCameraOff ? (
                      <VideoOff className="w-5 h-5" />
                    ) : (
                      <Video className="w-5 h-5" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={onSwitchFacingMode}
                    aria-label="Alternar câmera frontal e traseira"
                    title="Alternar câmera frontal/traseira"
                    className="w-11 h-11 rounded-full flex items-center justify-center bg-slate-800/90 hover:bg-slate-700 text-white border border-white/15 transition-colors cursor-pointer"
                  >
                    <SwitchCamera className="w-5 h-5" />
                  </button>
                </div>
              </div>
            </div>

            {mediaError && (
              <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                <span>{mediaError}</span>
                <button
                  type="button"
                  onClick={onRetryMedia}
                  className="inline-flex items-center gap-1 font-semibold text-amber-900 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  Tentar novamente
                </button>
              </div>
            )}

            {/* Hardware Device Selectors */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="lobby-mic-select"
                  className="block text-xs font-medium text-slate-600 mb-1"
                >
                  Microfone
                </label>
                <select
                  id="lobby-mic-select"
                  value={selectedAudioInput}
                  onChange={(e) => onSelectAudioInput(e.target.value)}
                  disabled={devices.audioInputs.length === 0}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-slate-800 focus:outline-none focus:border-blue-600 disabled:opacity-50"
                >
                  {devices.audioInputs.length === 0 ? (
                    <option value="">Nenhum microfone detectado</option>
                  ) : (
                    devices.audioInputs.map((d, i) => (
                      <option key={d.deviceId || i} value={d.deviceId}>
                        {d.label || `Microfone ${i + 1}`}
                      </option>
                    ))
                  )}
                </select>
              </div>

              <div>
                <label
                  htmlFor="lobby-cam-select"
                  className="block text-xs font-medium text-slate-600 mb-1"
                >
                  Câmera
                </label>
                <select
                  id="lobby-cam-select"
                  value={selectedVideoInput}
                  onChange={(e) => onSelectVideoInput(e.target.value)}
                  disabled={devices.videoInputs.length === 0}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-slate-800 focus:outline-none focus:border-blue-600 disabled:opacity-50"
                >
                  {devices.videoInputs.length === 0 ? (
                    <option value="">Nenhuma câmera detectada</option>
                  ) : (
                    devices.videoInputs.map((d, i) => (
                      <option key={d.deviceId || i} value={d.deviceId}>
                        {d.label || `Câmera ${i + 1}`}
                      </option>
                    ))
                  )}
                </select>
              </div>
            </div>
          </div>

          {/* Join Panel */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-6 sm:p-8">
            <h1 className="font-display text-2xl font-bold text-slate-900 mb-2">
              Pronto para participar?
            </h1>
            <p className="text-sm text-slate-600 mb-6">
              Confira seu áudio e vídeo antes de entrar na sala{' '}
              <span className="font-mono font-medium text-slate-900">{roomCode}</span>.
            </p>

            {/* Live Room Presence from Server */}
            <div className="mb-6 pb-5 border-b border-slate-200 flex items-start gap-3">
              <Users className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" aria-hidden="true" />
              <div className="text-sm">
                {roomSummary && roomSummary.participantCount > 0 ? (
                  <>
                    <p className="font-medium text-slate-900 tabular-nums">
                      {roomSummary.participantCount}{' '}
                      {roomSummary.participantCount === 1
                        ? 'pessoa já está na sala'
                        : 'pessoas já estão na sala'}
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {roomSummary.participants.map((p) => p.name).join(', ')}
                    </p>
                  </>
                ) : (
                  <p className="text-slate-600">Ninguém entrou na chamada ainda</p>
                )}
              </div>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="display-name-input"
                  className="block text-sm font-medium text-slate-700 mb-1.5"
                >
                  Seu nome na reunião
                </label>
                <input
                  id="display-name-input"
                  type="text"
                  maxLength={48}
                  value={displayName}
                  onChange={(e) => {
                    onDisplayNameChange(e.target.value);
                    if (nameError) setNameError(null);
                  }}
                  placeholder="Ex.: Ana Silva"
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
                />
                {nameError && (
                  <p role="alert" className="text-xs text-red-600 mt-1.5">
                    {nameError}
                  </p>
                )}
              </div>

              <button
                type="submit"
                className="w-full py-3 px-5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
              >
                Participar agora
              </button>
            </form>
          </div>
        </div>
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between gap-4">
          <div className="inline-flex items-center gap-2 font-display text-sm font-bold text-slate-900 whitespace-nowrap">
            <BrandLogo size={28} />
            <span>Rede Apostólica Atos</span>
          </div>
          <span className="text-xs text-slate-500">Pré-sala de áudio e vídeo</span>
        </div>
      </footer>
    </div>
  );
}
