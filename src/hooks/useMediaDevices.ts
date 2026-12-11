import { useCallback, useEffect, useRef, useState } from 'react';

export interface MediaDeviceLists {
  audioInputs: MediaDeviceInfo[];
  videoInputs: MediaDeviceInfo[];
  audioOutputs: MediaDeviceInfo[];
}

function formatMediaErrorMessage(err: unknown, context: 'both' | 'video' | 'audio'): string {
  const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: string }).name) : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    if (context === 'video') {
      return 'Permissão da câmera bloqueada. Autorize a câmera nas configurações do navegador e toque em Tentar novamente.';
    }
    return 'Permissão de câmera/microfone bloqueada. Toque no ícone de cadeado na barra de endereço para liberar o acesso e tente novamente.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'A câmera ou o microfone está em uso por outro aplicativo. Feche outros apps e toque em Tentar novamente.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'Nenhuma câmera ou microfone disponível foi encontrado neste dispositivo.';
  }
  if (name === 'SecurityError') {
    return 'O acesso à câmera exige uma conexão segura (HTTPS).';
  }
  return 'Não foi possível iniciar câmera ou microfone neste dispositivo. Verifique as permissões do navegador.';
}

export function useMediaDevices() {
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [isCameraOff, setIsCameraOff] = useState(false);
  const [isMirrorEnabled, setIsMirrorEnabled] = useState(true);
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [isLoadingMedia, setIsLoadingMedia] = useState(false);

  const [devices, setDevices] = useState<MediaDeviceLists>({
    audioInputs: [],
    videoInputs: [],
    audioOutputs: [],
  });
  const [selectedAudioInput, setSelectedAudioInput] = useState<string>('');
  const [selectedVideoInput, setSelectedVideoInput] = useState<string>('');
  const [selectedAudioOutput, setSelectedAudioOutput] = useState<string>('');

  const localStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const facingModeRef = useRef<'user' | 'environment'>('user');
  const isInitializingRef = useRef(false);

  facingModeRef.current = facingMode;

  const refreshDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const audioInputs = list.filter((d) => d.kind === 'audioinput');
      const videoInputs = list.filter((d) => d.kind === 'videoinput');
      const audioOutputs = list.filter((d) => d.kind === 'audiooutput');
      setDevices({ audioInputs, videoInputs, audioOutputs });

      setSelectedAudioInput((prev) => prev || audioInputs[0]?.deviceId || '');
      setSelectedVideoInput((prev) => prev || videoInputs[0]?.deviceId || '');
      setSelectedAudioOutput((prev) => prev || audioOutputs[0]?.deviceId || '');
    } catch {
      // ignore enumeration errors
    }
  }, []);

  const stopLocalMedia = useCallback(() => {
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => track.stop());
      localStreamRef.current = null;
      setLocalStream(null);
    }
  }, []);

  const stopScreenShare = useCallback(() => {
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((track) => track.stop());
      screenStreamRef.current = null;
      setScreenStream(null);
    }
  }, []);

  const initLocalMedia = useCallback(
    async (opts?: {
      audioDeviceId?: string;
      videoDeviceId?: string;
      preferredFacingMode?: 'user' | 'environment';
      preserveMuteState?: boolean;
      preserveCameraState?: boolean;
    }) => {
      if (isInitializingRef.current) return localStreamRef.current;

      if (!window.isSecureContext && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
        setMediaError('Para abrir a câmera no celular, acesse o link usando HTTPS.');
        setIsCameraOff(true);
        setIsMuted(true);
        return null;
      }

      if (!navigator.mediaDevices?.getUserMedia) {
        setMediaError('Este navegador não oferece suporte à captura de câmera e microfone.');
        setIsCameraOff(true);
        setIsMuted(true);
        return null;
      }

      isInitializingRef.current = true;
      setIsLoadingMedia(true);
      setMediaError(null);

      const targetFacing = opts?.preferredFacingMode || facingModeRef.current;
      const audioConstraint: MediaTrackConstraints | boolean = opts?.audioDeviceId
        ? { deviceId: { exact: opts.audioDeviceId }, echoCancellation: true, noiseSuppression: true }
        : { echoCancellation: true, noiseSuppression: true };

      const videoConstraint: MediaTrackConstraints | boolean = opts?.videoDeviceId
        ? { deviceId: { exact: opts.videoDeviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { facingMode: { ideal: targetFacing }, width: { ideal: 1280 }, height: { ideal: 720 } };

      let stream: MediaStream | null = null;
      let lastError: unknown = null;

      // Stop previous tracks BEFORE opening new ones — crucial on Android/iOS where opening a second camera lock fails!
      stopLocalMedia();

      // Attempt 1: Ideal constraints
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: audioConstraint,
          video: videoConstraint,
        });
      } catch (err1) {
        lastError = err1;
        // Attempt 2: Relaxed generic constraints (handles mobile OverconstrainedError)
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: true,
            video: { facingMode: targetFacing },
          });
        } catch (err2) {
          lastError = err2;
          // Attempt 3: Bare minimum audio+video
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              audio: true,
              video: true,
            });
          } catch (err3) {
            lastError = err3;
            // Attempt 4: Video-only (in case mic permission was denied or mic busy)
            try {
              stream = await navigator.mediaDevices.getUserMedia({
                audio: false,
                video: { facingMode: targetFacing },
              });
              setIsMuted(true);
              setMediaError('Câmera conectada, mas o microfone não pôde ser acessado.');
            } catch {
              try {
                stream = await navigator.mediaDevices.getUserMedia({
                  audio: false,
                  video: true,
                });
                setIsMuted(true);
                setMediaError('Câmera conectada, mas o microfone não pôde ser acessado.');
              } catch (errVideo) {
                // Attempt 5: Audio-only fallback
                try {
                  stream = await navigator.mediaDevices.getUserMedia({
                    audio: true,
                    video: false,
                  });
                  setIsCameraOff(true);
                  setMediaError(formatMediaErrorMessage(errVideo, 'video'));
                } catch (errAudio) {
                  lastError = errAudio;
                  setIsCameraOff(true);
                  setIsMuted(true);
                  setMediaError(formatMediaErrorMessage(lastError, 'both'));
                }
              }
            }
          }
        }
      }

      if (stream) {
        const hasAudio = stream.getAudioTracks().length > 0;
        const hasVideo = stream.getVideoTracks().length > 0;

        if (hasAudio && !opts?.preserveMuteState) {
          setIsMuted(false);
        } else if (!hasAudio) {
          setIsMuted(true);
        }

        if (hasVideo && !opts?.preserveCameraState) {
          setIsCameraOff(false);
        } else if (!hasVideo) {
          setIsCameraOff(true);
        }

        stream.getAudioTracks().forEach((t) => {
          t.enabled = opts?.preserveMuteState ? !isMuted : true;
        });
        stream.getVideoTracks().forEach((t) => {
          t.enabled = opts?.preserveCameraState ? !isCameraOff : true;
        });

        localStreamRef.current = stream;
        setLocalStream(stream);
      }

      await refreshDevices();
      isInitializingRef.current = false;
      setIsLoadingMedia(false);
      return stream;
    },
    [isCameraOff, isMuted, refreshDevices, stopLocalMedia],
  );

  const toggleMute = useCallback(async () => {
    if (!localStreamRef.current || localStreamRef.current.getAudioTracks().length === 0) {
      const s = await initLocalMedia({
        audioDeviceId: selectedAudioInput || undefined,
        videoDeviceId: selectedVideoInput || undefined,
        preserveCameraState: true,
      });
      if (s && s.getAudioTracks().length > 0) {
        setIsMuted(false);
      }
      return;
    }

    setIsMuted((prev) => {
      const next = !prev;
      localStreamRef.current?.getAudioTracks().forEach((t) => {
        t.enabled = !next;
      });
      return next;
    });
  }, [initLocalMedia, selectedAudioInput, selectedVideoInput]);

  const toggleCamera = useCallback(async () => {
    const currentStream = localStreamRef.current;
    const videoTracks = currentStream?.getVideoTracks() || [];
    const hasLiveVideoTrack = videoTracks.some((t) => t.readyState === 'live');

    if (!currentStream || !hasLiveVideoTrack) {
      try {
        const videoOnly = await navigator.mediaDevices.getUserMedia({
          video: selectedVideoInput
            ? { deviceId: { exact: selectedVideoInput }, width: { ideal: 1280 }, height: { ideal: 720 } }
            : { facingMode: facingModeRef.current },
        });
        const newVideoTrack = videoOnly.getVideoTracks()[0];
        if (newVideoTrack) {
          if (currentStream) {
            // Remove ended video tracks and attach fresh one
            currentStream.getVideoTracks().forEach((t) => {
              currentStream.removeTrack(t);
              t.stop();
            });
            currentStream.addTrack(newVideoTrack);
            const refreshed = new MediaStream(currentStream.getTracks());
            localStreamRef.current = refreshed;
            setLocalStream(refreshed);
          } else {
            localStreamRef.current = videoOnly;
            setLocalStream(videoOnly);
          }
          setIsCameraOff(false);
          setMediaError(null);
          await refreshDevices();
          return;
        }
      } catch (err) {
        setMediaError(formatMediaErrorMessage(err, 'video'));
        return;
      }
    }

    setIsCameraOff((prev) => {
      const next = !prev;
      localStreamRef.current?.getVideoTracks().forEach((t) => {
        t.enabled = !next;
      });
      return next;
    });
  }, [refreshDevices, selectedVideoInput]);

  const switchFacingMode = useCallback(async () => {
    const nextFacing: 'user' | 'environment' =
      facingModeRef.current === 'user' ? 'environment' : 'user';
    setFacingMode(nextFacing);
    setIsMirrorEnabled(nextFacing === 'user');
    setSelectedVideoInput('');
    await initLocalMedia({
      audioDeviceId: selectedAudioInput || undefined,
      preferredFacingMode: nextFacing,
      preserveMuteState: true,
    });
  }, [initLocalMedia, selectedAudioInput]);

  const startScreenShare = useCallback(async (): Promise<MediaStream | null> => {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setMediaError('Compartilhamento de tela não é suportado neste navegador.');
      return null;
    }
    try {
      const display = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
      });
      stopScreenShare();
      screenStreamRef.current = display;
      setScreenStream(display);

      const videoTrack = display.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          stopScreenShare();
        };
      }
      return display;
    } catch {
      return null;
    }
  }, [stopScreenShare]);

  const changeAudioInput = useCallback(
    async (deviceId: string) => {
      setSelectedAudioInput(deviceId);
      await initLocalMedia({
        audioDeviceId: deviceId,
        videoDeviceId: selectedVideoInput || undefined,
      });
    },
    [initLocalMedia, selectedVideoInput],
  );

  const changeVideoInput = useCallback(
    async (deviceId: string) => {
      setSelectedVideoInput(deviceId);
      await initLocalMedia({
        audioDeviceId: selectedAudioInput || undefined,
        videoDeviceId: deviceId,
      });
    },
    [initLocalMedia, selectedAudioInput],
  );

  useEffect(() => {
    const handler = () => {
      void refreshDevices();
    };
    navigator.mediaDevices?.addEventListener?.('devicechange', handler);
    return () => {
      navigator.mediaDevices?.removeEventListener?.('devicechange', handler);
    };
  }, [refreshDevices]);

  return {
    localStream,
    screenStream,
    isMuted,
    isCameraOff,
    isMirrorEnabled,
    setIsMirrorEnabled,
    facingMode,
    switchFacingMode,
    mediaError,
    isLoadingMedia,
    devices,
    selectedAudioInput,
    selectedVideoInput,
    selectedAudioOutput,
    setSelectedAudioOutput,
    initLocalMedia,
    stopLocalMedia,
    toggleMute,
    toggleCamera,
    startScreenShare,
    stopScreenShare,
    changeAudioInput,
    changeVideoInput,
  };
}
