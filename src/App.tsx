/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, RotateCcw } from 'lucide-react';
import { BrandLogo } from './components/BrandLogo';
import { HomeView } from './components/HomeView';
import { MeetingRoom } from './components/MeetingRoom';
import { PreJoinLobby } from './components/PreJoinLobby';
import { useMediaDevices } from './hooks/useMediaDevices';
import { useVirtualBackground } from './hooks/useVirtualBackground';
import type { RecentRoomRecord, RoomAccessState } from './types/meeting';
import {
  loadCustomBackgroundUrl,
  loadSavedBackgroundId,
  saveBackgroundId,
  saveCustomBackgroundUrl,
} from './utils/backgrounds';
import {
  clearVerifiedProofForRoom,
  generateRandomHex,
  loadHostTokenForRoom,
  loadVerifiedProofForRoom,
  saveHostTokenForRoom,
  sha256Hex,
} from './utils/roomAuth';
import {
  getAvatarColor,
  getParticipantId,
  loadRecentRooms,
  loadSavedName,
  parseRoomInput,
  saveDisplayName,
  saveRecentRoom,
} from './utils/roomCode';

type AppStage = 'home' | 'lobby' | 'room' | 'ended';

const CREATOR_ROOMS_STORAGE_KEY = 'rda_creator_rooms_v1';

function loadCreatorRooms(): Set<string> {
  try {
    const raw = sessionStorage.getItem(CREATOR_ROOMS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as string[];
    return Array.isArray(parsed) ? new Set(parsed) : new Set();
  } catch {
    return new Set();
  }
}

function saveCreatorRoom(code: string): void {
  try {
    const existing = loadCreatorRooms();
    existing.add(code);
    sessionStorage.setItem(CREATOR_ROOMS_STORAGE_KEY, JSON.stringify(Array.from(existing)));
  } catch {
    // ignore
  }
}

export default function App() {
  const [stage, setStage] = useState<AppStage>(() => {
    const params = new URLSearchParams(window.location.search);
    const sala = params.get('sala') || params.get('room');
    const parsed = sala ? parseRoomInput(sala) : null;
    return parsed ? 'lobby' : 'home';
  });

  const [roomCode, setRoomCode] = useState<string>(() => {
    const params = new URLSearchParams(window.location.search);
    const sala = params.get('sala') || params.get('room');
    return (sala ? parseRoomInput(sala) : null) || '';
  });

  const [displayName, setDisplayName] = useState<string>(() => loadSavedName());
  const [recentRooms, setRecentRooms] = useState<RecentRoomRecord[]>(() => loadRecentRooms());
  const [isCreating, setIsCreating] = useState(false);
  const [selectedBackgroundId, setSelectedBackgroundId] = useState<string>(() => loadSavedBackgroundId());
  const [customBackgroundUrl, setCustomBackgroundUrl] = useState<string | null>(() =>
    loadCustomBackgroundUrl(),
  );
  const [creatorRooms, setCreatorRooms] = useState<Set<string>>(() => loadCreatorRooms());
  const [passwordProof, setPasswordProof] = useState<string | null>(() =>
    roomCode ? loadVerifiedProofForRoom(roomCode) : null,
  );
  const [initialRoomAccess, setInitialRoomAccess] = useState<RoomAccessState | null>(null);
  const [joinErrorMessage, setJoinErrorMessage] = useState<string | null>(null);
  const [endedNotice, setEndedNotice] = useState<{ title: string; subtitle: string; canRejoin: boolean } | null>(
    null,
  );

  const participantId = useMemo(() => getParticipantId(), []);
  const avatarColor = useMemo(() => getAvatarColor(participantId), [participantId]);

  const isCreator = Boolean(roomCode && creatorRooms.has(roomCode));
  const hostToken = useMemo(() => {
    if (!roomCode) return null;
    return loadHostTokenForRoom(roomCode);
  }, [roomCode, isCreator]);

  const {
    localStream,
    screenStream,
    isMuted,
    isCameraOff,
    isMirrorEnabled,
    setIsMirrorEnabled,
    switchFacingMode,
    mediaError,
    isLoadingMedia,
    isRequestingMic,
    micPermissionBlocked,
    micAttemptCount,
    devices,
    selectedAudioInput,
    selectedVideoInput,
    selectedAudioOutput,
    setSelectedAudioOutput,
    initLocalMedia,
    stopLocalMedia,
    toggleMute,
    forceMute,
    toggleCamera,
    startScreenShare,
    stopScreenShare,
    changeAudioInput,
    changeVideoInput,
  } = useMediaDevices();

  const {
    effectiveStream,
    isInitializingBg,
    bgError,
  } = useVirtualBackground({
    rawStream: localStream,
    isCameraOff,
    backgroundId: selectedBackgroundId,
    customImageUrl: customBackgroundUrl,
  });

  const handleSelectBackground = useCallback((id: string) => {
    setSelectedBackgroundId(id);
    saveBackgroundId(id);
  }, []);

  const handleUploadCustomBackground = useCallback((dataUrl: string) => {
    setCustomBackgroundUrl(dataUrl);
    saveCustomBackgroundUrl(dataUrl);
  }, []);

  const lobbyInitAttemptedRef = useRef(false);

  // Reset auto-init flag whenever leaving lobby
  useEffect(() => {
    if (stage !== 'lobby') {
      lobbyInitAttemptedRef.current = false;
    }
  }, [stage]);

  // Initialize camera/mic once automatically when entering lobby
  useEffect(() => {
    if (stage === 'lobby' && !localStream && !isLoadingMedia && !lobbyInitAttemptedRef.current) {
      lobbyInitAttemptedRef.current = true;
      void initLocalMedia();
    }
  }, [stage, localStream, isLoadingMedia, initLocalMedia]);

  // Sync URL query string with active room
  useEffect(() => {
    const url = new URL(window.location.href);
    if ((stage === 'lobby' || stage === 'room') && roomCode) {
      url.searchParams.set('sala', roomCode);
    } else if (stage === 'home') {
      url.searchParams.delete('sala');
      url.searchParams.delete('room');
    }
    window.history.replaceState({}, '', url.toString());
  }, [stage, roomCode]);

  // Handle browser back/forward navigation
  useEffect(() => {
    const handlePopState = () => {
      const params = new URLSearchParams(window.location.search);
      const sala = params.get('sala') || params.get('room');
      const parsed = sala ? parseRoomInput(sala) : null;
      if (!parsed) {
        stopScreenShare();
        stopLocalMedia();
        setRoomCode('');
        setStage('home');
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [stopLocalMedia, stopScreenShare]);

  const handleCreateMeeting = useCallback(async () => {
    setIsCreating(true);
    lobbyInitAttemptedRef.current = true;
    void initLocalMedia();
    setJoinErrorMessage(null);
    setEndedNotice(null);
    setInitialRoomAccess(null);

    const newHostToken = generateRandomHex(24);
    const hostTokenHash = await sha256Hex(newHostToken);

    try {
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          creatorId: participantId,
          hostTokenHash,
        }),
      });
      if (!res.ok) throw new Error('Falha ao criar sala');
      const data = (await res.json()) as { roomCode: string; roomAccess?: RoomAccessState };
      saveHostTokenForRoom(data.roomCode, newHostToken);
      saveCreatorRoom(data.roomCode);
      setCreatorRooms((prev) => new Set(prev).add(data.roomCode));
      if (data.roomAccess) {
        setInitialRoomAccess(data.roomAccess);
      }
      setRoomCode(data.roomCode);
      setStage('lobby');
    } catch {
      const chars = 'abcdefghijkmnpqrstuvwxyz23456789';
      const seg = (len: number) =>
        Array.from({ length: len }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
      const fallbackCode = `${seg(3)}-${seg(4)}-${seg(3)}`;
      saveHostTokenForRoom(fallbackCode, newHostToken);
      saveCreatorRoom(fallbackCode);
      setCreatorRooms((prev) => new Set(prev).add(fallbackCode));
      setRoomCode(fallbackCode);
      setStage('lobby');
    } finally {
      setIsCreating(false);
    }
  }, [initLocalMedia, participantId]);

  const handleJoinCode = useCallback(
    (code: string) => {
      lobbyInitAttemptedRef.current = true;
      void initLocalMedia();
      setJoinErrorMessage(null);
      setEndedNotice(null);
      setInitialRoomAccess(null);
      setPasswordProof(loadVerifiedProofForRoom(code));
      setRoomCode(code);
      setStage('lobby');
    },
    [initLocalMedia],
  );

  const handleEnterRoom = useCallback(
    (opts?: { verifiedProof?: string; initialRoomAccess?: RoomAccessState }) => {
      const trimmed = displayName.trim() || 'Convidado';
      setDisplayName(trimmed);
      saveDisplayName(trimmed);
      setRecentRooms(saveRecentRoom(roomCode));
      if (opts?.verifiedProof) {
        setPasswordProof(opts.verifiedProof);
      }
      if (opts?.initialRoomAccess) {
        setInitialRoomAccess(opts.initialRoomAccess);
      }
      setJoinErrorMessage(null);
      setEndedNotice(null);
      setStage('room');
    },
    [displayName, roomCode],
  );

  const handleJoinDenied = useCallback(
    (reason: 'wrong_password' | 'kicked', message: string) => {
      if (reason === 'kicked') {
        stopScreenShare();
        stopLocalMedia();
        setEndedNotice({
          title: 'Você foi removido da sala',
          subtitle: message || 'O administrador encerrou sua participação nesta chamada.',
          canRejoin: false,
        });
        setStage('ended');
        return;
      }
      clearVerifiedProofForRoom(roomCode);
      setPasswordProof(null);
      setJoinErrorMessage(message || 'Informe a senha correta da sala para participar.');
      setStage('lobby');
    },
    [roomCode, stopLocalMedia, stopScreenShare],
  );

  const handleKicked = useCallback(
    (message: string) => {
      stopScreenShare();
      stopLocalMedia();
      setEndedNotice({
        title: 'Você foi removido da sala',
        subtitle: message || 'O administrador encerrou sua participação nesta chamada.',
        canRejoin: false,
      });
      setStage('ended');
    },
    [stopLocalMedia, stopScreenShare],
  );

  const handleLeaveRoom = useCallback(() => {
    stopScreenShare();
    stopLocalMedia();
    setEndedNotice(null);
    setStage('ended');
  }, [stopLocalMedia, stopScreenShare]);

  const handleBackHome = useCallback(() => {
    stopScreenShare();
    stopLocalMedia();
    setRoomCode('');
    setJoinErrorMessage(null);
    setEndedNotice(null);
    setStage('home');
  }, [stopLocalMedia, stopScreenShare]);

  const handleRejoinLobby = useCallback(() => {
    lobbyInitAttemptedRef.current = true;
    setEndedNotice(null);
    setStage('lobby');
    void initLocalMedia();
  }, [initLocalMedia]);

  if (stage === 'home') {
    return (
      <HomeView
        recentRooms={recentRooms}
        onCreateMeeting={handleCreateMeeting}
        onJoinCode={handleJoinCode}
        isCreating={isCreating}
      />
    );
  }

  if (stage === 'lobby') {
    return (
      <PreJoinLobby
        roomCode={roomCode}
        participantId={participantId}
        isCreator={isCreator}
        hostToken={hostToken}
        displayName={displayName}
        onDisplayNameChange={setDisplayName}
        avatarColor={avatarColor}
        localStream={effectiveStream}
        isMuted={isMuted}
        isCameraOff={isCameraOff}
        isMirrorEnabled={isMirrorEnabled}
        mediaError={mediaError}
        isLoadingMedia={isLoadingMedia}
        isRequestingMic={isRequestingMic}
        micPermissionBlocked={micPermissionBlocked}
        micAttemptCount={micAttemptCount}
        devices={devices}
        selectedAudioInput={selectedAudioInput}
        selectedVideoInput={selectedVideoInput}
        selectedBackgroundId={selectedBackgroundId}
        customBackgroundUrl={customBackgroundUrl}
        isInitializingBg={isInitializingBg}
        bgError={bgError}
        joinErrorMessage={joinErrorMessage}
        onClearJoinError={() => setJoinErrorMessage(null)}
        onSelectBackground={handleSelectBackground}
        onUploadCustomBackground={handleUploadCustomBackground}
        onToggleMute={() => {
          void toggleMute();
        }}
        onToggleCamera={() => {
          void toggleCamera();
        }}
        onSwitchFacingMode={() => {
          void switchFacingMode();
        }}
        onSelectAudioInput={(id) => {
          void changeAudioInput(id);
        }}
        onSelectVideoInput={(id) => {
          void changeVideoInput(id);
        }}
        onRetryMedia={() => {
          void initLocalMedia();
        }}
        onJoinCall={handleEnterRoom}
        onBack={handleBackHome}
      />
    );
  }

  if (stage === 'ended') {
    const canRejoin = endedNotice ? endedNotice.canRejoin : true;
    return (
      <div className="min-h-dvh bg-slate-50 text-slate-900 flex flex-col">
        <header className="border-b border-slate-200 bg-white">
          <div className="max-w-6xl mx-auto px-6 h-16 flex items-center justify-between">
            <span className="inline-flex items-center gap-2.5 font-display text-lg font-bold text-slate-900">
              <BrandLogo size={34} />
              <span>Rede de Discipulos</span>
            </span>
          </div>
        </header>

        <main className="flex-1 flex items-center justify-center p-6">
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl p-8 text-center">
            <h1 className="font-display text-2xl font-bold text-slate-900 mb-2">
              {endedNotice ? endedNotice.title : 'Você saiu da reunião'}
            </h1>
            <p className="text-sm text-slate-600 mb-6">
              {endedNotice ? (
                endedNotice.subtitle
              ) : (
                <>
                  A chamada na sala{' '}
                  <span className="font-mono font-medium text-slate-900">{roomCode}</span> foi
                  encerrada neste dispositivo.
                </>
              )}
            </p>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-3">
              {canRejoin && (
                <button
                  type="button"
                  onClick={handleRejoinLobby}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-blue-600 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-4 h-4" aria-hidden="true" />
                  <span>Participar novamente</span>
                </button>
              )}

              <button
                type="button"
                onClick={handleBackHome}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                <span>Voltar ao início</span>
              </button>
            </div>
          </div>
        </main>

        <footer className="border-t border-slate-200 bg-white">
          <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between gap-4">
            <span className="inline-flex items-center gap-2 font-display text-sm font-bold text-slate-900">
              <BrandLogo size={28} />
              <span>Rede Apostólica Atos</span>
            </span>
            <span className="text-xs text-slate-500">Chamada encerrada</span>
          </div>
        </footer>
      </div>
    );
  }

  return (
    <MeetingRoom
      roomCode={roomCode}
      participantId={participantId}
      isCreator={isCreator}
      hostToken={hostToken}
      passwordProof={passwordProof}
      initialRoomAccess={initialRoomAccess}
      displayName={displayName || 'Convidado'}
      avatarColor={avatarColor}
      localStream={effectiveStream}
      screenStream={screenStream}
      isMuted={isMuted}
      isCameraOff={isCameraOff}
      isMirrorEnabled={isMirrorEnabled}
      onToggleMirror={setIsMirrorEnabled}
      devices={devices}
      selectedAudioInput={selectedAudioInput}
      selectedVideoInput={selectedVideoInput}
      selectedAudioOutput={selectedAudioOutput}
      selectedBackgroundId={selectedBackgroundId}
      customBackgroundUrl={customBackgroundUrl}
      isInitializingBg={isInitializingBg}
      bgError={bgError}
      onSelectBackground={handleSelectBackground}
      onUploadCustomBackground={handleUploadCustomBackground}
      onSelectAudioInput={(id) => {
        void changeAudioInput(id);
      }}
      onSelectVideoInput={(id) => {
        void changeVideoInput(id);
      }}
      onSelectAudioOutput={setSelectedAudioOutput}
      onToggleMute={() => {
        void toggleMute();
      }}
      onForceMute={forceMute}
      onToggleCamera={() => {
        void toggleCamera();
      }}
      onSwitchFacingMode={() => {
        void switchFacingMode();
      }}
      onStartScreenShare={startScreenShare}
      onStopScreenShare={stopScreenShare}
      mediaError={mediaError}
      isRequestingMic={isRequestingMic}
      micPermissionBlocked={micPermissionBlocked}
      micAttemptCount={micAttemptCount}
      onJoinDenied={handleJoinDenied}
      onKicked={handleKicked}
      onLeave={handleLeaveRoom}
    />
  );
}
