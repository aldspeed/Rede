import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Captions,
  Check,
  Copy,
  Globe,
  Hand,
  Image as ImageIcon,
  Info,
  KeyRound,
  LayoutGrid,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  MonitorOff,
  MonitorUp,
  PhoneOff,
  RefreshCw,
  Settings,
  ShieldCheck,
  Smile,
  Users,
  Video,
  VideoOff,
  X,
} from 'lucide-react';
import type { MediaDeviceLists } from '../hooks/useMediaDevices';
import { useMeetingRoom } from '../hooks/useMeetingRoom';
import type { Participant, RoomAccessState } from '../types/meeting';
import { buildShareUrl, formatDuration } from '../utils/roomCode';
import { BackgroundPicker } from './BackgroundPicker';
import { BrandLogo } from './BrandLogo';
import { MeetingSidebar, type SidebarTab } from './MeetingSidebar';
import { ParticipantTile } from './ParticipantTile';
import { RoomAccessControlPanel } from './RoomAccessControlPanel';

const CallTimer = memo(function CallTimer() {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <span className="font-mono text-sm font-medium text-slate-200 tabular-nums">
      {formatDuration(elapsedSeconds)}
    </span>
  );
});

const REACTION_EMOJIS = ['👍', '👏', '❤️', '🎉', '😂', '😮'];

interface MeetingRoomProps {
  roomCode: string;
  participantId: string;
  isCreator: boolean;
  hostToken: string | null;
  passwordProof: string | null;
  initialRoomAccess: RoomAccessState | null;
  displayName: string;
  avatarColor: string;
  localStream: MediaStream | null;
  screenStream: MediaStream | null;
  isMuted: boolean;
  isCameraOff: boolean;
  isMirrorEnabled: boolean;
  onToggleMirror: (val: boolean) => void;
  devices: MediaDeviceLists;
  selectedAudioInput: string;
  selectedVideoInput: string;
  selectedAudioOutput: string;
  selectedBackgroundId: string;
  customBackgroundUrl: string | null;
  isInitializingBg: boolean;
  bgError: string | null;
  onSelectBackground: (id: string) => void;
  onUploadCustomBackground: (dataUrl: string) => void;
  onSelectAudioInput: (id: string) => void;
  onSelectVideoInput: (id: string) => void;
  onSelectAudioOutput: (id: string) => void;
  onToggleMute: () => void;
  onForceMute: () => void;
  onToggleCamera: () => void;
  onStartScreenShare: () => Promise<MediaStream | null>;
  onStopScreenShare: () => void;
  mediaError: string | null;
  isRequestingMic: boolean;
  micPermissionBlocked: boolean;
  micAttemptCount: number;
  onJoinDenied: (reason: 'wrong_password' | 'kicked', message: string) => void;
  onKicked: (message: string) => void;
  onLeave: () => void;
}

export function MeetingRoom({
  roomCode,
  participantId,
  isCreator,
  hostToken,
  passwordProof,
  initialRoomAccess,
  displayName,
  avatarColor,
  localStream,
  screenStream,
  isMuted,
  isCameraOff,
  isMirrorEnabled,
  onToggleMirror,
  devices,
  selectedAudioInput,
  selectedVideoInput,
  selectedAudioOutput,
  selectedBackgroundId,
  customBackgroundUrl,
  isInitializingBg,
  bgError,
  onSelectBackground,
  onUploadCustomBackground,
  onSelectAudioInput,
  onSelectVideoInput,
  onSelectAudioOutput,
  onToggleMute,
  onForceMute,
  onToggleCamera,
  onStartScreenShare,
  onStopScreenShare,
  mediaError,
  isRequestingMic,
  micPermissionBlocked,
  micAttemptCount,
  onJoinDenied,
  onKicked,
  onLeave,
}: MeetingRoomProps) {
  const [handRaised, setHandRaised] = useState(false);
  const [layoutMode, setLayoutMode] = useState<'grid' | 'spotlight'>('grid');
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('chat');
  const [unreadChat, setUnreadChat] = useState(0);
  const [showReactionsMenu, setShowReactionsMenu] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [showBackgroundsModal, setShowBackgroundsModal] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [micLockedTip, setMicLockedTip] = useState<string | null>(null);

  const prevMessageCountRef = useRef(0);

  const {
    connectionState,
    participants,
    remoteStreams,
    messages,
    reactions,
    captions,
    captionsEnabled,
    setCaptionsEnabled,
    captionsSupported,
    serverError,
    roomAccess,
    isAdmin,
    adminNotice,
    clearAdminNotice,
    sendChatMessage,
    sendReaction,
    muteParticipant,
    muteAllParticipants,
    setAllowParticipantUnmute,
    updateRoomAccess,
    kickParticipant,
  } = useMeetingRoom({
    roomCode,
    participantId,
    displayName,
    avatarColor,
    localStream,
    screenStream,
    isMuted,
    isCameraOff,
    handRaised,
    enabled: true,
    isCreator,
    hostToken,
    passwordProof,
    initialRoomAccess,
    onForceMute,
    onJoinDenied,
    onKicked,
  });

  const isMicLockedForUser = !isAdmin && !roomAccess.allowParticipantUnmute;

  const handleToggleMuteClick = useCallback(() => {
    if (isMicLockedForUser) {
      setMicLockedTip('O administrador bloqueou o microfone para participantes.');
      window.setTimeout(() => setMicLockedTip(null), 3500);
      return;
    }
    onToggleMute();
  }, [isMicLockedForUser, onToggleMute]);

  // Track unread chat messages when drawer is closed or on another tab
  useEffect(() => {
    if (messages.length > prevMessageCountRef.current) {
      const added = messages.length - prevMessageCountRef.current;
      if (!sidebarOpen || sidebarTab !== 'chat') {
        setUnreadChat((prev) => prev + added);
      }
    }
    prevMessageCountRef.current = messages.length;
  }, [messages.length, sidebarOpen, sidebarTab]);

  useEffect(() => {
    if (sidebarOpen && sidebarTab === 'chat') {
      setUnreadChat(0);
    }
  }, [sidebarOpen, sidebarTab]);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const key = e.key.toLowerCase();
      if (key === 'm') {
        e.preventDefault();
        handleToggleMuteClick();
      } else if (key === 'v') {
        e.preventDefault();
        onToggleCamera();
      } else if (key === 'h') {
        e.preventDefault();
        setHandRaised((prev) => !prev);
      } else if (key === 'c') {
        e.preventDefault();
        setSidebarTab('chat');
        setSidebarOpen((prev) => !prev);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleToggleMuteClick, onToggleCamera]);

  // Ensure local participant is always represented even before first WS snapshot settles
  const effectiveParticipants: Participant[] = useMemo(() => {
    const hasLocal = participants.some((p) => p.id === participantId);
    if (hasLocal) return participants;
    return [
      {
        id: participantId,
        name: displayName,
        isMuted,
        isCameraOff,
        isScreenSharing: Boolean(screenStream),
        handRaised,
        joinedAt: Date.now(),
        avatarColor,
      },
      ...participants,
    ];
  }, [
    avatarColor,
    displayName,
    handRaised,
    isCameraOff,
    isMuted,
    participantId,
    participants,
    screenStream,
  ]);

  const activeScreenSharer = effectiveParticipants.find((p) => p.isScreenSharing) || null;
  const spotlightParticipant =
    effectiveParticipants.find((p) => p.id === pinnedId) ||
    activeScreenSharer ||
    (layoutMode === 'spotlight'
      ? effectiveParticipants.find((p) => p.id !== participantId) || effectiveParticipants[0]
      : null);

  const isSpotlightView = Boolean(
    spotlightParticipant && effectiveParticipants.length > 1 && (layoutMode === 'spotlight' || pinnedId || activeScreenSharer),
  );

  const openDrawer = (tab: SidebarTab) => {
    if (sidebarOpen && sidebarTab === tab) {
      setSidebarOpen(false);
    } else {
      setSidebarTab(tab);
      setSidebarOpen(true);
    }
  };

  const handleTogglePin = useCallback((id: string) => {
    setPinnedId((prev) => (prev === id ? null : id));
  }, []);

  const handleToggleScreenShare = async () => {
    if (screenStream) {
      onStopScreenShare();
    } else {
      await onStartScreenShare();
    }
  };

  const handleCopyInvite = async () => {
    const shareUrl = buildShareUrl(roomCode);
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2000);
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
          setCopiedCode(true);
          window.setTimeout(() => setCopiedCode(false), 2000);
        }
      } catch {
        // ignore
      }
    }
  };

  const getGridClass = (count: number) => {
    if (count <= 1) return 'grid-cols-1 max-w-4xl mx-auto w-full';
    if (count === 2) return 'grid-cols-1 md:grid-cols-2';
    if (count <= 4) return 'grid-cols-1 sm:grid-cols-2';
    if (count <= 6) return 'grid-cols-2 lg:grid-cols-3';
    return 'grid-cols-2 md:grid-cols-3 xl:grid-cols-4';
  };

  const getStreamForParticipant = (p: Participant): MediaStream | null => {
    if (p.id === participantId) {
      return screenStream || localStream;
    }
    return remoteStreams[p.id] || null;
  };

  return (
    <div className="h-dvh w-full bg-[#0B1120] text-slate-100 flex flex-col overflow-hidden">
      {/* Subtle Top Bar */}
      <header className="h-12 px-4 sm:px-6 border-b border-slate-800/80 bg-[#0F172A] flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <span className="inline-flex items-center gap-2 font-display text-sm font-bold text-white whitespace-nowrap">
            <BrandLogo size={28} />
            <span>Rede de Discipulos</span>
          </span>
          <span className="text-slate-600" aria-hidden="true">
            ·
          </span>
          <span className="font-mono text-xs text-slate-300 truncate">{roomCode}</span>
          {connectionState === 'connecting' && (
            <span className="text-xs text-slate-400 font-medium whitespace-nowrap">
              Conectando...
            </span>
          )}
          {connectionState === 'reconnecting' && (
            <span className="text-xs text-amber-400 font-medium whitespace-nowrap">
              Reconectando...
            </span>
          )}
          {serverError && (
            <span className="text-xs text-red-400 font-medium truncate">{serverError}</span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => openDrawer('details')}
            title={
              roomAccess.accessMode === 'password'
                ? 'Sala restrita com senha'
                : 'Sala aberta a todos'
            }
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
              roomAccess.accessMode === 'password'
                ? 'bg-amber-500/15 text-amber-300 border border-amber-500/35 hover:bg-amber-500/25'
                : 'bg-slate-800/80 text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
          >
            {roomAccess.accessMode === 'password' ? (
              <>
                <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Com senha</span>
              </>
            ) : (
              <>
                <Globe className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Aberta</span>
              </>
            )}
          </button>

          {effectiveParticipants.length > 1 && (
            <button
              type="button"
              onClick={() => {
                if (pinnedId) setPinnedId(null);
                setLayoutMode((prev) => (prev === 'grid' ? 'spotlight' : 'grid'));
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-slate-800/80 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
            >
              {isSpotlightView ? (
                <>
                  <LayoutGrid className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Grade</span>
                </>
              ) : (
                <>
                  <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Destaque</span>
                </>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={handleCopyInvite}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-200 bg-slate-800/80 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
          >
            {copiedCode ? (
              <>
                <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                <span>Copiado</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Copiar link</span>
              </>
            )}
          </button>
        </div>
      </header>

      {/* Main Video Stage + Optional Side Drawer */}
      <div className="flex-1 flex min-h-0 relative">
        <main className="flex-1 min-w-0 p-3 sm:p-4 flex flex-col relative overflow-hidden">
          {(adminNotice || micLockedTip) && (
            <div className="mb-3 mx-auto max-w-xl flex items-center justify-between gap-3 px-4 py-2 rounded-xl bg-blue-600/20 border border-blue-500/40 text-xs text-blue-100">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-blue-300 shrink-0" aria-hidden="true" />
                <span>{micLockedTip || adminNotice}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  clearAdminNotice();
                  setMicLockedTip(null);
                }}
                aria-label="Fechar aviso"
                className="text-blue-200 hover:text-white cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {isSpotlightView && spotlightParticipant ? (
            <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-3">
              {/* Primary Stage */}
              <div className="flex-1 min-h-0">
                <ParticipantTile
                  participant={spotlightParticipant}
                  stream={getStreamForParticipant(spotlightParticipant)}
                  isLocal={spotlightParticipant.id === participantId}
                  isMirrored={isMirrorEnabled}
                  isPinned={pinnedId === spotlightParticipant.id}
                  isHost={spotlightParticipant.id === roomAccess.hostId}
                  canAdminMute={
                    isAdmin &&
                    spotlightParticipant.id !== participantId &&
                    !spotlightParticipant.isMuted
                  }
                  onAdminMute={muteParticipant}
                  onTogglePin={handleTogglePin}
                  audioOutputDeviceId={selectedAudioOutput}
                />
              </div>

              {/* Filmstrip */}
              <div className="h-32 lg:h-full lg:w-64 shrink-0 flex lg:flex-col gap-3 overflow-x-auto lg:overflow-y-auto">
                {effectiveParticipants
                  .filter((p) => p.id !== spotlightParticipant.id)
                  .map((p) => (
                    <div key={p.id} className="w-48 lg:w-full h-full lg:h-40 shrink-0">
                      <ParticipantTile
                        participant={p}
                        stream={getStreamForParticipant(p)}
                        isLocal={p.id === participantId}
                        isMirrored={isMirrorEnabled}
                        isPinned={pinnedId === p.id}
                        isHost={p.id === roomAccess.hostId}
                        canAdminMute={isAdmin && p.id !== participantId && !p.isMuted}
                        onAdminMute={muteParticipant}
                        onTogglePin={handleTogglePin}
                        audioOutputDeviceId={selectedAudioOutput}
                        compact
                      />
                    </div>
                  ))}
              </div>
            </div>
          ) : (
            <div
              className={`flex-1 min-h-0 grid gap-3 auto-rows-fr ${getGridClass(
                effectiveParticipants.length,
              )}`}
            >
              {effectiveParticipants.map((p) => (
                <ParticipantTile
                  key={p.id}
                  participant={p}
                  stream={getStreamForParticipant(p)}
                  isLocal={p.id === participantId}
                  isMirrored={isMirrorEnabled}
                  isPinned={pinnedId === p.id}
                  isHost={p.id === roomAccess.hostId}
                  canAdminMute={isAdmin && p.id !== participantId && !p.isMuted}
                  onAdminMute={muteParticipant}
                  onTogglePin={handleTogglePin}
                  audioOutputDeviceId={selectedAudioOutput}
                />
              ))}
            </div>
          )}

          {/* Missing Mic / Media Error Helper */}
          {(mediaError || !localStream?.getAudioTracks().some((t) => t.readyState === 'live')) && (
            <div className="mt-3 mx-auto max-w-xl flex flex-col items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500/15 border border-amber-500/35 text-xs text-amber-100 text-center">
              <span>{mediaError || 'Microfone ainda não está conectado neste aparelho.'}</span>
              {micAttemptCount > 0 && micPermissionBlocked && (
                <span className="text-amber-300 font-medium">
                  Toque confirmado — o aplicativo manteve o microfone bloqueado pelo sistema.
                </span>
              )}
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={handleToggleMuteClick}
                  disabled={isRequestingMic}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-amber-400/20 hover:bg-amber-400/30 border border-amber-400/40 font-semibold text-amber-200 disabled:opacity-60 cursor-pointer"
                >
                  {isRequestingMic && <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                  <span>{isRequestingMic ? 'Verificando...' : 'Ativar microfone'}</span>
                </button>
                {micPermissionBlocked && (
                  <button
                    type="button"
                    onClick={handleCopyInvite}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-slate-900/80 hover:bg-slate-800 border border-amber-400/30 font-semibold text-amber-100 cursor-pointer"
                  >
                    {copiedCode ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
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

          {/* Solo Helper Banner */}
          {effectiveParticipants.length === 1 && (
            <div className="mt-3 mx-auto flex flex-wrap items-center justify-center gap-3 px-4 py-2 rounded-xl bg-slate-900/90 border border-slate-800 text-xs text-slate-300">
              <span>Você é o único participante na sala no momento.</span>
              <button
                type="button"
                onClick={handleCopyInvite}
                className="font-semibold text-blue-400 hover:text-blue-300 cursor-pointer"
              >
                {copiedCode ? 'Link copiado!' : 'Copiar link para convidar alguém'}
              </button>
            </div>
          )}

          {/* Floating Reactions Overlay */}
          <div className="pointer-events-none absolute inset-x-0 bottom-6 flex justify-center">
            <div className="relative w-80 h-44">
              {reactions.map((r, index) => (
                <div
                  key={r.id}
                  className="animate-reaction-float absolute bottom-0 flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-900/85 border border-slate-700/80 shadow-lg"
                  style={{
                    left: `${18 + ((index * 23) % 62)}%`,
                  }}
                >
                  <span className="text-xl leading-none">{r.emoji}</span>
                  <span className="text-[11px] font-medium text-slate-200 whitespace-nowrap">
                    {r.senderName}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Live Captions Bar */}
          {captionsEnabled && (
            <div className="mt-2 mx-auto max-w-2xl w-full px-4 py-2.5 rounded-xl bg-black/80 border border-slate-800 text-center">
              {!captionsSupported ? (
                <p className="text-xs text-amber-300">
                  Legendas automáticas por voz não são suportadas neste navegador (use Chrome ou
                  Edge com microfone ativo).
                </p>
              ) : captions.length === 0 ? (
                <p className="text-xs text-slate-400">
                  Legendas ao vivo ativadas (pt-BR) · Fale para transcrever...
                </p>
              ) : (
                <div className="space-y-1">
                  {captions.map((c) => (
                    <p key={c.id} className="text-sm text-white leading-snug">
                      <span className="font-semibold text-blue-300 mr-1.5">
                        {c.senderName}:
                      </span>
                      <span className={c.isFinal ? 'text-white' : 'text-slate-300'}>
                        {c.text}
                      </span>
                    </p>
                  ))}
                </div>
              )}
            </div>
          )}
        </main>

        {/* Side Drawer (Desktop docked, Mobile full overlay) */}
        {sidebarOpen && (
          <div className="fixed inset-0 z-30 sm:static sm:inset-auto sm:z-auto flex justify-end bg-black/50 sm:bg-transparent">
            <MeetingSidebar
              activeTab={sidebarTab}
              onTabChange={setSidebarTab}
              onClose={() => setSidebarOpen(false)}
              roomCode={roomCode}
              participants={effectiveParticipants}
              localParticipantId={participantId}
              pinnedId={pinnedId}
              onTogglePin={(id) => setPinnedId((prev) => (prev === id ? null : id))}
              messages={messages}
              onSendMessage={sendChatMessage}
              isAdmin={isAdmin}
              roomAccess={roomAccess}
              onMuteParticipant={muteParticipant}
              onMuteAll={muteAllParticipants}
              onToggleAllowUnmute={setAllowParticipantUnmute}
              onUpdateRoomAccess={updateRoomAccess}
              onKickParticipant={kickParticipant}
            />
          </div>
        )}
      </div>

      {/* Bottom Control Dock */}
      <footer className="h-20 px-2.5 sm:px-6 border-t border-slate-800/80 bg-[#0F172A] flex items-center justify-between gap-2 sm:gap-4 shrink-0">
        {/* Left: Brand, Timer & Code */}
        <div className="hidden md:flex items-center gap-3 min-w-0">
          <span className="inline-flex items-center gap-1.5 font-display text-xs font-semibold text-slate-200 whitespace-nowrap">
            <BrandLogo size={26} />
            <span>Rede Apostólica Atos</span>
          </span>
          <span className="text-slate-700" aria-hidden="true">
            ·
          </span>
          <CallTimer />
          <span className="text-slate-600" aria-hidden="true">
            |
          </span>
          <span className="font-mono text-xs text-slate-400 truncate">{roomCode}</span>
        </div>

        {/* Center: Primary Call Controls */}
        <div className="flex items-center justify-center gap-1.5 sm:gap-2.5 flex-1 md:flex-initial">
          <button
            type="button"
            onClick={handleToggleMuteClick}
            disabled={isRequestingMic}
            aria-label={
              isMicLockedForUser
                ? 'Microfone bloqueado pelo administrador'
                : isMuted
                  ? 'Ativar microfone (M)'
                  : 'Desativar microfone (M)'
            }
            title={
              isMicLockedForUser
                ? 'Microfone bloqueado pelo administrador'
                : isMuted
                  ? 'Ativar microfone (M)'
                  : 'Desativar microfone (M)'
            }
            className={`w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
              isMuted
                ? 'bg-red-600 hover:bg-red-700 text-white'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-100'
            } ${isMicLockedForUser ? 'opacity-75' : ''}`}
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
            aria-label={isCameraOff ? 'Ligar câmera (V)' : 'Desligar câmera (V)'}
            title={isCameraOff ? 'Ligar câmera (V)' : 'Desligar câmera (V)'}
            className={`w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
              isCameraOff
                ? 'bg-red-600 hover:bg-red-700 text-white'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-100'
            }`}
          >
            {isCameraOff ? <VideoOff className="w-5 h-5" /> : <Video className="w-5 h-5" />}
          </button>

          <button
            type="button"
            onClick={() => setHandRaised((prev) => !prev)}
            aria-label={handRaised ? 'Baixar a mão (H)' : 'Levantar a mão (H)'}
            title={handRaised ? 'Baixar a mão (H)' : 'Levantar a mão (H)'}
            className={`w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
              handRaised
                ? 'bg-amber-500 hover:bg-amber-600 text-slate-950'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-100'
            }`}
          >
            <Hand className="w-5 h-5" />
          </button>

          {/* Reactions Menu */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowReactionsMenu((prev) => !prev)}
              aria-label="Enviar reação"
              title="Enviar reação"
              className={`w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                showReactionsMenu
                  ? 'bg-blue-600 text-white'
                  : 'bg-slate-800 hover:bg-slate-700 text-slate-100'
              }`}
            >
              <Smile className="w-5 h-5" />
            </button>

            {showReactionsMenu && (
              <div className="absolute bottom-14 left-1/2 -translate-x-1/2 px-2 py-1.5 rounded-2xl bg-slate-900 border border-slate-700 shadow-xl flex items-center gap-1 z-20">
                {REACTION_EMOJIS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => {
                      sendReaction(emoji);
                      setShowReactionsMenu(false);
                    }}
                    className="w-9 h-9 rounded-xl hover:bg-slate-800 text-lg flex items-center justify-center transition-transform hover:scale-110 cursor-pointer"
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setCaptionsEnabled((prev) => !prev)}
            aria-label="Legendas ao vivo"
            title="Legendas ao vivo"
            className={`hidden sm:flex w-11 h-11 rounded-full items-center justify-center transition-colors cursor-pointer ${
              captionsEnabled
                ? 'bg-blue-600 hover:bg-blue-700 text-white'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-100'
            }`}
          >
            <Captions className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={() => setShowBackgroundsModal(true)}
            aria-label="Ambientes de fundo"
            title="Ambientes de fundo"
            className={`w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
              showBackgroundsModal || selectedBackgroundId !== 'none'
                ? 'bg-blue-600 hover:bg-blue-700 text-white'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-100'
            }`}
          >
            <ImageIcon className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={() => openDrawer('chat')}
            aria-label="Chat da reunião"
            title="Chat da reunião (C)"
            className={`relative w-10 h-10 sm:w-auto sm:px-3.5 sm:h-11 rounded-full flex items-center justify-center gap-1.5 text-xs font-semibold transition-colors cursor-pointer ${
              sidebarOpen && sidebarTab === 'chat'
                ? 'bg-blue-600 hover:bg-blue-700 text-white'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-100'
            }`}
          >
            <MessageSquare className="w-5 h-5 sm:w-4 sm:h-4" aria-hidden="true" />
            <span className="hidden sm:inline">Chat</span>
            {unreadChat > 0 && (
              <span className="absolute -top-1 -right-1 sm:static px-1.5 py-0.5 text-[10px] font-bold bg-blue-500 text-white rounded-full tabular-nums">
                {unreadChat}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setShowSettingsModal(true)}
            aria-label="Configurações"
            title="Configurações"
            className={`relative w-10 h-10 sm:w-11 sm:h-11 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
              showSettingsModal || screenStream
                ? 'bg-blue-600 hover:bg-blue-700 text-white'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-100'
            }`}
          >
            <Settings className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={onLeave}
            aria-label="Sair da chamada"
            title="Sair da chamada"
            className="w-10 h-10 sm:w-auto sm:px-4 sm:h-11 rounded-full bg-red-600 hover:bg-red-700 text-white flex items-center justify-center gap-2 text-sm font-semibold transition-colors cursor-pointer ml-0.5 sm:ml-1"
          >
            <PhoneOff className="w-4 h-4" aria-hidden="true" />
            <span className="hidden sm:inline">Sair</span>
          </button>
        </div>

        {/* Right: Drawer Controls */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => openDrawer('participants')}
            aria-label="Participantes"
            title="Participantes"
            className={`h-10 px-2.5 sm:px-3 rounded-xl flex items-center gap-1.5 text-xs font-medium transition-colors cursor-pointer tabular-nums ${
              sidebarOpen && sidebarTab === 'participants'
                ? 'bg-blue-600 text-white'
                : 'bg-slate-800/80 hover:bg-slate-800 text-slate-200'
            }`}
          >
            <Users className="w-4 h-4" aria-hidden="true" />
            <span className="hidden sm:inline">{effectiveParticipants.length}</span>
          </button>

          <button
            type="button"
            onClick={() => openDrawer('details')}
            aria-label="Detalhes da sala"
            title="Detalhes da sala"
            className={`hidden sm:flex w-10 h-10 rounded-xl items-center justify-center transition-colors cursor-pointer ${
              sidebarOpen && sidebarTab === 'details'
                ? 'bg-blue-600 text-white'
                : 'bg-slate-800/80 hover:bg-slate-800 text-slate-200'
            }`}
          >
            <Info className="w-4 h-4" />
          </button>
        </div>
      </footer>

      {/* Configuration Menu Modal */}
      {showSettingsModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="settings-modal-title"
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-slate-900 border border-slate-800 p-5 sm:p-6 space-y-5 max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h2 id="settings-modal-title" className="font-display text-lg font-bold text-white">
                Configurações
              </h2>
              <button
                type="button"
                onClick={() => setShowSettingsModal(false)}
                aria-label="Fechar configurações"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Screen Share Section (All Users) */}
            <div className="space-y-2.5">
              <span className="block text-xs font-semibold text-slate-300">
                Transmissão de tela
              </span>
              <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
                <p className="text-xs text-slate-400 leading-relaxed">
                  {screenStream
                    ? 'Sua tela está sendo transmitida para todos os participantes da sala.'
                    : 'Compartilhe sua tela, janela ou guia com os participantes da reunião.'}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    void (async () => {
                      await handleToggleScreenShare();
                      setShowSettingsModal(false);
                    })();
                  }}
                  className={`w-full py-2.5 px-3.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                    screenStream
                      ? 'bg-red-600 hover:bg-red-700 text-white'
                      : 'bg-blue-600 hover:bg-blue-700 text-white'
                  }`}
                >
                  {screenStream ? (
                    <>
                      <MonitorOff className="w-4 h-4" aria-hidden="true" />
                      <span>Parar transmissão de tela</span>
                    </>
                  ) : (
                    <>
                      <MonitorUp className="w-4 h-4" aria-hidden="true" />
                      <span>Transmitir tela</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Room Access Control Section (Room Admin Only) */}
            {isAdmin && (
              <div className="pt-4 border-t border-slate-800">
                <RoomAccessControlPanel
                  roomAccess={roomAccess}
                  onUpdateRoomAccess={updateRoomAccess}
                  title="Controle de acesso"
                />
              </div>
            )}

            {/* Audio, Video & Preferences */}
            <div className="pt-4 border-t border-slate-800 space-y-4">
              <span className="block text-xs font-semibold text-slate-300">
                Áudio, vídeo e preferências
              </span>
              <div>
                <label
                  htmlFor="modal-mic-select"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  Microfone
                </label>
                <select
                  id="modal-mic-select"
                  value={selectedAudioInput}
                  onChange={(e) => onSelectAudioInput(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-slate-950 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-blue-500"
                >
                  {devices.audioInputs.length === 0 ? (
                    <option value="">Nenhum microfone disponível</option>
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
                  htmlFor="modal-cam-select"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  Câmera
                </label>
                <select
                  id="modal-cam-select"
                  value={selectedVideoInput}
                  onChange={(e) => onSelectVideoInput(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-slate-950 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-blue-500"
                >
                  {devices.videoInputs.length === 0 ? (
                    <option value="">Nenhuma câmera disponível</option>
                  ) : (
                    devices.videoInputs.map((d, i) => (
                      <option key={d.deviceId || i} value={d.deviceId}>
                        {d.label || `Câmera ${i + 1}`}
                      </option>
                    ))
                  )}
                </select>
              </div>

              {devices.audioOutputs.length > 0 && (
                <div>
                  <label
                    htmlFor="modal-speaker-select"
                    className="block text-xs font-medium text-slate-300 mb-1.5"
                  >
                    Saída de áudio
                  </label>
                  <select
                    id="modal-speaker-select"
                    value={selectedAudioOutput}
                    onChange={(e) => onSelectAudioOutput(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-slate-950 border border-slate-700 rounded-lg text-slate-100 focus:outline-none focus:border-blue-500"
                  >
                    {devices.audioOutputs.map((d, i) => (
                      <option key={d.deviceId || i} value={d.deviceId}>
                        {d.label || `Alto-falante ${i + 1}`}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <label className="flex items-center justify-between pt-2 cursor-pointer">
                <span className="text-sm text-slate-200">Espelhar minha câmera</span>
                <input
                  type="checkbox"
                  checked={isMirrorEnabled}
                  onChange={(e) => onToggleMirror(e.target.checked)}
                  className="w-4 h-4 accent-blue-600 rounded"
                />
              </label>

              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-sm text-slate-200">Legendas automáticas (pt-BR)</span>
                <input
                  type="checkbox"
                  checked={captionsEnabled}
                  onChange={(e) => setCaptionsEnabled(e.target.checked)}
                  className="w-4 h-4 accent-blue-600 rounded"
                />
              </label>
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={() => setShowSettingsModal(false)}
                className="px-4 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg cursor-pointer"
              >
                Concluído
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Virtual Backgrounds Modal */}
      {showBackgroundsModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="backgrounds-modal-title"
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-lg rounded-2xl bg-slate-900 border border-slate-800 p-5 sm:p-6 space-y-5 max-h-[90dvh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h2 id="backgrounds-modal-title" className="font-display text-lg font-bold text-white">
                Escolher ambiente de fundo
              </h2>
              <button
                type="button"
                onClick={() => setShowBackgroundsModal(false)}
                aria-label="Fechar ambientes de fundo"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isCameraOff && (
              <p className="text-xs text-slate-400">
                Ligue a sua câmera para visualizar o ambiente de fundo escolhido em tempo real.
              </p>
            )}

            <BackgroundPicker
              selectedId={selectedBackgroundId}
              customImageUrl={customBackgroundUrl}
              onSelect={onSelectBackground}
              onUploadCustom={onUploadCustomBackground}
              isInitializing={isInitializingBg}
              error={bgError}
              theme="dark"
            />

            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={() => setShowBackgroundsModal(false)}
                className="px-4 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg cursor-pointer"
              >
                Concluído
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
