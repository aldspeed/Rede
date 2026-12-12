import { memo, useEffect, useRef, useState } from 'react';
import mqtt from 'mqtt';
import {
  ArrowLeft,
  Check,
  Copy,
  Eye,
  EyeOff,
  Globe,
  Image as ImageIcon,
  KeyRound,
  Mic,
  MicOff,
  RefreshCw,
  ShieldCheck,
  SwitchCamera,
  Video,
  VideoOff,
  Users,
} from 'lucide-react';
import type { RoomAccessMode, RoomAccessState, RoomSummary } from '../types/meeting';
import type { MediaDeviceLists } from '../hooks/useMediaDevices';
import { useAudioLevel } from '../hooks/useAudioLevel';
import {
  computeRoomPasswordVerifier,
  generateRandomHex,
  saveVerifiedProofForRoom,
  sha256Hex,
  timingSafeEqualHex,
} from '../utils/roomAuth';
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
  participantId: string;
  isCreator: boolean;
  hostToken: string | null;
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
  joinErrorMessage?: string | null;
  onClearJoinError?: () => void;
  onSelectBackground: (id: string) => void;
  onUploadCustomBackground: (dataUrl: string) => void;
  onToggleMute: () => void;
  onToggleCamera: () => void;
  onSwitchFacingMode: () => void;
  onSelectAudioInput: (deviceId: string) => void;
  onSelectVideoInput: (deviceId: string) => void;
  onRetryMedia: () => void;
  onJoinCall: (opts?: { verifiedProof?: string; initialRoomAccess?: RoomAccessState }) => void;
  onBack: () => void;
}

export function PreJoinLobby({
  roomCode,
  participantId,
  isCreator,
  hostToken,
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
  joinErrorMessage,
  onClearJoinError,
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
  const [remoteAccess, setRemoteAccess] = useState<RoomAccessState | null>(null);
  const [copied, setCopied] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [showBgPicker, setShowBgPicker] = useState(false);

  // Creator room access setup state
  const [creatorAccessMode, setCreatorAccessMode] = useState<RoomAccessMode>('open');
  const [creatorPassword, setCreatorPassword] = useState('');
  const [showCreatorPass, setShowCreatorPass] = useState(false);

  // Guest password verification state
  const [guestPassword, setGuestPassword] = useState('');
  const [showGuestPass, setShowGuestPass] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);

  const remoteAccessRef = useRef<RoomAccessState | null>(null);
  remoteAccessRef.current = remoteAccess;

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

    const adoptAccess = (incoming?: Partial<RoomAccessState> | null) => {
      if (!active || !incoming) return;
      const prev = remoteAccessRef.current;
      const incomingVersion = incoming.version ?? 0;
      const incomingUpdated = incoming.updatedAt ?? 0;
      const shouldUpdate =
        !prev ||
        incomingVersion > prev.version ||
        (!prev.hostId && Boolean(incoming.hostId)) ||
        (incomingVersion === prev.version && incomingUpdated > prev.updatedAt) ||
        (incoming.accessMode === 'password' && prev.accessMode === 'open' && incomingVersion >= prev.version);
      if (!shouldUpdate) return;
      const next: RoomAccessState = {
        hostId: incoming.hostId ?? prev?.hostId ?? null,
        hostTokenHash: incoming.hostTokenHash ?? prev?.hostTokenHash,
        accessMode: incoming.accessMode === 'password' ? 'password' : 'open',
        allowParticipantUnmute: incoming.allowParticipantUnmute !== false,
        passwordSalt: incoming.passwordSalt,
        passwordVerifier: incoming.passwordVerifier,
        version: incomingVersion,
        updatedAt: incomingUpdated || Date.now(),
      };
      remoteAccessRef.current = next;
      setRemoteAccess(next);
    };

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
      const currentAccess = remoteAccessRef.current;
      setRoomSummary({
        roomCode,
        exists: list.length > 0 || Boolean(currentAccess?.hostId) || currentAccess?.accessMode === 'password',
        participantCount: list.length,
        participants: list,
        hostId: currentAccess?.hostId ?? null,
        accessMode: currentAccess?.accessMode ?? 'open',
        allowParticipantUnmute: currentAccess?.allowParticipantUnmute ?? true,
        passwordSalt: currentAccess?.passwordSalt,
        passwordVerifier: currentAccess?.passwordVerifier,
        version: currentAccess?.version ?? 0,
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
          if (data.exists || data.accessMode === 'password' || data.hostId) {
            adoptAccess({
              hostId: data.hostId,
              hostTokenHash: data.hostTokenHash,
              accessMode: data.accessMode,
              allowParticipantUnmute: data.allowParticipantUnmute,
              passwordSalt: data.passwordSalt,
              passwordVerifier: data.passwordVerifier,
              version: data.version,
              updatedAt: Date.now(),
            });
          }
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
          roomAccess?: RoomAccessState;
        };
        if (pkt.roomAccess) {
          adoptAccess(pkt.roomAccess);
        }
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
        } else if (pkt.kind === 'room:access') {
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

  const effectiveIsAdmin = isCreator || remoteAccess?.hostId === participantId;
  const requiresPassword =
    !effectiveIsAdmin &&
    (remoteAccess?.accessMode === 'password' || Boolean(joinErrorMessage));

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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) {
      setNameError('Digite seu nome para aparecer aos outros participantes.');
      return;
    }
    setNameError(null);
    setPasswordError(null);
    onClearJoinError?.();

    if (effectiveIsAdmin) {
      const computedHostTokenHash = hostToken ? await sha256Hex(hostToken) : remoteAccess?.hostTokenHash;
      if (creatorAccessMode === 'password') {
        const cleanPass = creatorPassword.trim();
        if (!cleanPass) {
          setPasswordError('Defina uma senha para abrir a sala como restrita.');
          return;
        }
        setIsVerifying(true);
        try {
          const salt = generateRandomHex(16);
          const verifier = await computeRoomPasswordVerifier(roomCode, salt, cleanPass);
          const initialRoomAccess: RoomAccessState = {
            hostId: participantId,
            hostTokenHash: computedHostTokenHash,
            accessMode: 'password',
            allowParticipantUnmute: true,
            passwordSalt: salt,
            passwordVerifier: verifier,
            version: Math.max((remoteAccess?.version ?? 0) + 1, 2),
            updatedAt: Date.now(),
          };
          void fetch(`/api/rooms/${encodeURIComponent(roomCode)}/access`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              participantId,
              hostToken: hostToken || undefined,
              hostTokenHash: computedHostTokenHash,
              accessMode: 'password',
              passwordSalt: salt,
              passwordVerifier: verifier,
            }),
          }).catch(() => {});
          onJoinCall({ initialRoomAccess });
        } finally {
          setIsVerifying(false);
        }
        return;
      }

      const initialRoomAccess: RoomAccessState = {
        hostId: participantId,
        hostTokenHash: computedHostTokenHash,
        accessMode: 'open',
        allowParticipantUnmute: remoteAccess?.allowParticipantUnmute ?? true,
        version: Math.max((remoteAccess?.version ?? 0) + 1, 1),
        updatedAt: Date.now(),
      };
      onJoinCall({ initialRoomAccess });
      return;
    }

    if (requiresPassword) {
      const cleanPass = guestPassword.trim();
      if (!cleanPass) {
        setPasswordError('Informe a senha da sala para participar.');
        return;
      }

      setIsVerifying(true);
      try {
        let activeAccess = remoteAccessRef.current;

        // If we don't have passwordSalt locally yet, inspect server room state first
        if (!activeAccess?.passwordSalt) {
          try {
            const res = await fetch(`/api/rooms/${encodeURIComponent(roomCode)}`);
            if (res.ok) {
              const summary = (await res.json()) as RoomSummary;
              if (summary.accessMode === 'password' && summary.passwordSalt) {
                activeAccess = {
                  hostId: summary.hostId,
                  accessMode: summary.accessMode,
                  allowParticipantUnmute: summary.allowParticipantUnmute,
                  passwordSalt: summary.passwordSalt,
                  passwordVerifier: summary.passwordVerifier,
                  version: summary.version,
                  updatedAt: Date.now(),
                };
              }
            }
          } catch {
            // ignore fetch failure and fall through
          }
        }

        if (activeAccess?.accessMode === 'password' && activeAccess.passwordSalt) {
          const proof = await computeRoomPasswordVerifier(
            roomCode,
            activeAccess.passwordSalt,
            cleanPass,
          );

          if (activeAccess.passwordVerifier) {
            if (!timingSafeEqualHex(proof, activeAccess.passwordVerifier)) {
              setPasswordError('Senha incorreta. Confira com o administrador da sala.');
              return;
            }
          } else {
            const verifyRes = await fetch(`/api/rooms/${encodeURIComponent(roomCode)}/verify`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                participantId,
                passwordProof: proof,
              }),
            });
            if (verifyRes.ok) {
              const data = (await verifyRes.json()) as {
                allowed: boolean;
                message?: string;
                roomAccess?: RoomAccessState;
              };
              if (!data.allowed) {
                setPasswordError(data.message || 'Senha incorreta.');
                return;
              }
              if (data.roomAccess) activeAccess = data.roomAccess;
            }
          }

          saveVerifiedProofForRoom(roomCode, proof);
          onJoinCall({
            verifiedProof: proof,
            initialRoomAccess: activeAccess,
          });
          return;
        }

        // If room switched back to open while guest typed, allow cleanly
        onJoinCall({ initialRoomAccess: activeAccess || undefined });
      } finally {
        setIsVerifying(false);
      }
      return;
    }

    onJoinCall({ initialRoomAccess: remoteAccess || undefined });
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
            <p className="text-sm text-slate-600 mb-5">
              Confira seu áudio e vídeo antes de entrar na sala{' '}
              <span className="font-mono font-medium text-slate-900">{roomCode}</span>.
            </p>

            {/* Live Room Presence */}
            <div className="mb-5 pb-4 border-b border-slate-200 flex items-start gap-3">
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

            <form
              onSubmit={(e) => {
                void handleSubmit(e);
              }}
              className="space-y-4"
            >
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

              {/* Creator Room Access Configuration */}
              {effectiveIsAdmin && (
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                      <ShieldCheck className="w-4 h-4 text-blue-600" aria-hidden="true" />
                      <span>Controle da sala (Adm)</span>
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5 p-1 bg-white border border-slate-200 rounded-lg">
                    <button
                      type="button"
                      onClick={() => {
                        setCreatorAccessMode('open');
                        setPasswordError(null);
                      }}
                      className={`py-2 px-2.5 rounded-md text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                        creatorAccessMode === 'open'
                          ? 'bg-blue-600 text-white'
                          : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <Globe className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Aberta a todos</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCreatorAccessMode('password');
                        setPasswordError(null);
                      }}
                      className={`py-2 px-2.5 rounded-md text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                        creatorAccessMode === 'password'
                          ? 'bg-amber-600 text-white'
                          : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Com senha</span>
                    </button>
                  </div>

                  {creatorAccessMode === 'password' && (
                    <div className="space-y-1.5">
                      <label
                        htmlFor="creator-room-password"
                        className="block text-xs font-medium text-slate-700"
                      >
                        Senha de acesso da sala
                      </label>
                      <div className="relative">
                        <input
                          id="creator-room-password"
                          type={showCreatorPass ? 'text' : 'password'}
                          maxLength={48}
                          autoComplete="new-password"
                          value={creatorPassword}
                          onChange={(e) => {
                            setCreatorPassword(e.target.value);
                            if (passwordError) setPasswordError(null);
                          }}
                          placeholder="Digite uma senha para os convidados"
                          className="w-full pl-3.5 pr-9 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                        />
                        <button
                          type="button"
                          onClick={() => setShowCreatorPass((prev) => !prev)}
                          aria-label={showCreatorPass ? 'Ocultar senha' : 'Mostrar senha'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800 cursor-pointer"
                        >
                          {showCreatorPass ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                      <p className="text-[11px] text-slate-500">
                        Você também poderá silenciar microfones ou alterar a senha durante a reunião.
                      </p>
                    </div>
                  )}

                  {passwordError && (
                    <p role="alert" className="text-xs text-red-600">
                      {passwordError}
                    </p>
                  )}
                </div>
              )}

              {/* Guest Password Gate when room is restricted */}
              {requiresPassword && (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 space-y-2.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-amber-900">
                    <KeyRound className="w-4 h-4 text-amber-700 shrink-0" aria-hidden="true" />
                    <span>Sala restrita com senha</span>
                  </div>
                  <div className="relative">
                    <input
                      id="guest-room-password"
                      type={showGuestPass ? 'text' : 'password'}
                      maxLength={48}
                      autoComplete="off"
                      value={guestPassword}
                      onChange={(e) => {
                        setGuestPassword(e.target.value);
                        if (passwordError) setPasswordError(null);
                        onClearJoinError?.();
                      }}
                      placeholder="Digite a senha fornecida pelo administrador"
                      aria-label="Senha da sala"
                      className="w-full pl-3.5 pr-9 py-2.5 text-sm bg-white border border-amber-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                    />
                    <button
                      type="button"
                      onClick={() => setShowGuestPass((prev) => !prev)}
                      aria-label={showGuestPass ? 'Ocultar senha' : 'Mostrar senha'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      {showGuestPass ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                  {(passwordError || joinErrorMessage) && (
                    <p role="alert" className="text-xs font-medium text-red-700">
                      {passwordError || joinErrorMessage}
                    </p>
                  )}
                </div>
              )}

              <button
                type="submit"
                disabled={isVerifying}
                className="w-full py-3 px-5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
              >
                {isVerifying ? 'Verificando acesso...' : 'Participar agora'}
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
