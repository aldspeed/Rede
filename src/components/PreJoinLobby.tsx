import { memo, useEffect, useRef, useState } from 'react';
import mqtt from 'mqtt';
import {
  ArrowLeft,
  Check,
  Copy,
  Image as ImageIcon,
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
import { BackgroundPicker } from './BackgroundPicker';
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
  isRequestingMic: boolean;
  micPermissionBlocked: boolean;
  micAttemptCount: number;
  devices: MediaDeviceLists;
  selectedAudioInput: string;
  selectedVideoInput: string;
  selectedBackgroundId: string;
  customBackgroundUrl: string | null;
  isInitializingBg: boolean;
  bgError: string | null;
  onSelectBackground: (id: string) => void;
  onUploadCustomBackground: (dataUrl: string) => void;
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
  isRequestingMic,
  micPermissionBlocked,
  micAttemptCount,
  devices,
  selectedAudioInput,
  selectedVideoInput,
  selectedBackgroundId,
  customBackgroundUrl,
  isInitializingBg,
  bgError,
  onSelectBackground,
  onUploadCustomBackground,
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
  const [showBgPicker, setShowBgPicker] = useState(false);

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
    const mqttPeers = new Map<string, { id: string; name: string; avatarColor: string; lastSeen: number }>();
    let serverPeers: Array<{ id: string; name: string; avatarColor: string }> = [];

    const updateMergedSummary = () => {
      if (!active) return;
      const now = Date.now();
      const map = new Map<string, { id: string; name: string; avatarColor: string }>();
      for (const p of serverPeers) map.set(p.id, p);
      for (const [id, entry] of mqttPeers.entries()) {
        if (now - entry.lastSeen > 15000) {
          mqttPeers.delete(id);
        } else {
          map.set(id, { id: entry.id, name: entry.name, avatarColor: entry.avatarColor });
        }
      }
      const list = Array.from(map.values());
      setRoomSummary({
        roomCode,
        exists: list.length > 0,
        participantCount: list.length,
        participants: list,
      });
    };

    const fetchSummary = async () => {
      try {
        const res = await fetch(`/api/rooms/${encodeURIComponent(roomCode)}`);
        const contentType = res.headers.get('content-type') || '';
        if (!res.ok || !contentType.includes('application/json')) return;
        const data = (await res.json()) as RoomSummary;
        if (active) {
          serverPeers = data.participants || [];
          updateMergedSummary();
        }
      } catch {
        // ignore network hiccup
      }
    };

    const cleanRoom = roomCode.toLowerCase().replace(/[^a-z0-9]/g, '');
    const roomTopic = `rda-discipulos/v1-6735871d/cli/${cleanRoom}`;
    const peekerId = `lobby-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const client = mqtt.connect('wss://broker.emqx.io:8084/mqtt', {
      clientId: `rda-lby-${Math.random().toString(36).slice(2, 9)}`,
      clean: true,
      connectTimeout: 5000,
      reconnectPeriod: 3000,
    });

    client.on('connect', () => {
      if (!active) return;
      client.subscribe(roomTopic, { qos: 0 }, () => {
        if (active && client.connected) {
          client.publish(roomTopic, JSON.stringify({ kind: 'lobby:peek', senderId: peekerId }), { qos: 0 });
        }
      });
    });

    client.on('message', (_topic, payload) => {
      if (!active) return;
      try {
        const pkt = JSON.parse(payload.toString()) as {
          kind?: string;
          targetId?: string;
          participantId?: string;
          participant?: { id: string; name: string; avatarColor: string };
        };
        if (
          (pkt.kind === 'presence:reply' && (!pkt.targetId || pkt.targetId === peekerId) && pkt.participant) ||
          ((pkt.kind === 'hello' || pkt.kind === 'heartbeat' || pkt.kind === 'participant:updated') && pkt.participant)
        ) {
          mqttPeers.set(pkt.participant.id, {
            id: pkt.participant.id,
            name: pkt.participant.name,
            avatarColor: pkt.participant.avatarColor,
            lastSeen: Date.now(),
          });
          updateMergedSummary();
        } else if (pkt.kind === 'participant:left' && pkt.participantId) {
          mqttPeers.delete(pkt.participantId);
          updateMergedSummary();
        }
      } catch {
        // ignore
      }
    });

    void fetchSummary();
    const quickFollowUp = window.setTimeout(fetchSummary, 600);
    const interval = window.setInterval(fetchSummary, 3000);
    return () => {
      active = false;
      window.clearTimeout(quickFollowUp);
      window.clearInterval(interval);
      try {
        client.end(true);
      } catch {
        // ignore
      }
    };
  }, [roomCode]);

  const handleCopyLink = async () => {
    const shareUrl = buildShareUrl(roomCode);
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = shareUrl;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(textarea);
        if (ok) {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 2000);
        }
      } catch {
        // ignore clipboard errors
      }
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
                    disabled={isRequestingMic}
                    aria-label={isMuted ? 'Ativar microfone' : 'Desativar microfone'}
                    className={`w-11 h-11 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                      isMuted
                        ? 'bg-red-600 hover:bg-red-700 text-white'
                        : 'bg-slate-800/90 hover:bg-slate-700 text-white border border-white/15'
                    }`}
                  >
                    {isRequestingMic ? (
                      <RefreshCw className="w-5 h-5 animate-spin" />
                    ) : isMuted ? (
                      <MicOff className="w-5 h-5" />
                    ) : (
                      <Mic className="w-5 h-5" />
                    )}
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

                  <button
                    type="button"
                    onClick={() => setShowBgPicker((prev) => !prev)}
                    aria-label="Ambientes de fundo"
                    aria-expanded={showBgPicker}
                    title="Ambientes de fundo"
                    className={`w-11 h-11 rounded-full flex items-center justify-center transition-colors cursor-pointer border ${
                      showBgPicker || selectedBackgroundId !== 'none'
                        ? 'bg-blue-600 hover:bg-blue-700 text-white border-blue-500'
                        : 'bg-slate-800/90 hover:bg-slate-700 text-white border-white/15'
                    }`}
                  >
                    <ImageIcon className="w-5 h-5" />
                  </button>
                </div>
              </div>
            </div>

            {showBgPicker && (
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <BackgroundPicker
                  selectedId={selectedBackgroundId}
                  customImageUrl={customBackgroundUrl}
                  onSelect={onSelectBackground}
                  onUploadCustom={onUploadCustomBackground}
                  isInitializing={isInitializingBg}
                  error={bgError}
                  theme="light"
                />
              </div>
            )}

            {mediaError && (
              <div className="flex flex-col gap-2.5 px-4 py-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                <div className="space-y-1">
                  <p>{mediaError}</p>
                  {micAttemptCount > 0 && micPermissionBlocked && (
                    <p className="font-medium text-amber-800">
                      Toque confirmado — o aplicativo manteve o microfone bloqueado pelo sistema.
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={micPermissionBlocked && hasLiveVideo ? onToggleMute : onRetryMedia}
                    disabled={isRequestingMic || isLoadingMedia}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-900 text-white font-semibold hover:bg-amber-800 disabled:opacity-60 whitespace-nowrap cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${isRequestingMic || isLoadingMedia ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>
                      {isRequestingMic || isLoadingMedia ? 'Verificando...' : 'Tentar novamente'}
                    </span>
                  </button>
                  {micPermissionBlocked && (
                    <button
                      type="button"
                      onClick={handleCopyLink}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-amber-300 text-amber-950 font-semibold hover:bg-amber-100 whitespace-nowrap cursor-pointer"
                    >
                      {copied ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
                          <span>Link copiado!</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Copiar link para Chrome/Safari</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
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
