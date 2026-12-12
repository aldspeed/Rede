import { useCallback, useEffect, useRef, useState } from 'react';

export interface MediaDeviceLists {
  audioInputs: MediaDeviceInfo[];
  videoInputs: MediaDeviceInfo[];
  audioOutputs: MediaDeviceInfo[];
}

function isMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod|Mobi/i.test(navigator.userAgent || '');
}

function isEmbeddedOrInAppBrowser(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isWebView =
    /\bwv\b|WebView|FBAN|FBAV|Instagram|WhatsApp|Telegram|Line|GSA\/|TikTok|Snapchat|Crosswalk|Capacitor|Cordova/i.test(
      ua,
    );
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    Boolean((navigator as unknown as { standalone?: boolean }).standalone);
  const isIframe = window.self !== window.top;
  const isAndroidAppReferrer =
    typeof document !== 'undefined' && document.referrer.startsWith('android-app://');
  return isWebView || isStandalone || isIframe || isAndroidAppReferrer;
}

function isMicrophoneBlockedByPolicy(): boolean {
  if (typeof document === 'undefined') return false;
  const doc = document as unknown as {
    featurePolicy?: { allowsFeature?: (feature: string) => boolean };
    permissionsPolicy?: { allowsFeature?: (feature: string) => boolean };
  };
  const policy = doc.permissionsPolicy || doc.featurePolicy;
  if (policy && typeof policy.allowsFeature === 'function') {
    try {
      return !policy.allowsFeature('microphone');
    } catch {
      return false;
    }
  }
  return false;
}

function formatMediaErrorMessage(err: unknown, context: 'both' | 'video' | 'audio'): string {
  const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: string }).name) : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    const policyBlocked = isMicrophoneBlockedByPolicy();
    const inApp = isEmbeddedOrInAppBrowser();
    const mobile = isMobileDevice();

    if (policyBlocked && (context === 'audio' || context === 'both')) {
      return 'O acesso ao microfone foi bloqueado por esta janela do aplicativo. Copie o link abaixo e cole diretamente no Chrome ou Safari para usar o áudio.';
    }

    if (inApp || mobile) {
      if (context === 'video') {
        return 'A câmera está bloqueada neste aplicativo ou aparelho. Libere a Câmera nas Configurações do celular (Apps > Permissões) ou copie o link e abra no Chrome/Safari.';
      }
      if (context === 'audio') {
        return 'O microfone está bloqueado neste aplicativo ou aparelho. Vá em Configurações do celular > Apps > Permissões e libere o Microfone, ou copie o link abaixo e cole no Chrome/Safari.';
      }
      return 'Câmera e microfone estão bloqueados neste aplicativo ou aparelho. Libere as permissões nas Configurações do celular ou copie o link abaixo e abra no Chrome/Safari.';
    }

    if (context === 'video') {
      return 'Permissão da câmera bloqueada no navegador. Clique no ícone de ajustes ao lado do endereço do site para permitir a câmera e tente novamente.';
    }
    if (context === 'audio') {
      return 'Permissão do microfone bloqueada no navegador. Clique no ícone de ajustes ao lado do endereço do site para permitir o microfone e tente novamente.';
    }
    return 'Permissão de câmera e microfone bloqueada no navegador. Clique no ícone de ajustes ao lado do endereço do site para liberar e tente novamente.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'A câmera ou o microfone está em uso por outro aplicativo. Feche outros apps e toque em Tentar novamente.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'Nenhuma câmera ou microfone disponível foi encontrado neste dispositivo.';
  }
  if (name === 'SecurityError') {
    return 'O acesso à câmera e ao microfone exige uma conexão segura (HTTPS).';
  }
  return 'Não foi possível iniciar câmera ou microfone neste dispositivo. Verifique as permissões nas configurações do aparelho ou navegador.';
}

async function tryGetUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream | null> {
  try {
    return await navigator.mediaDevices.getUserMedia(constraints);
  } catch {
    return null;
  }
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
  const [isRequestingMic, setIsRequestingMic] = useState(false);
  const [micPermissionBlocked, setMicPermissionBlocked] = useState(false);
  const [micAttemptCount, setMicAttemptCount] = useState(0);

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
  const isMutedRef = useRef(isMuted);
  const isCameraOffRef = useRef(isCameraOff);
  const isInitializingRef = useRef(false);
  const intentionalStopTracksRef = useRef<WeakSet<MediaStreamTrack>>(new WeakSet());

  facingModeRef.current = facingMode;
  isMutedRef.current = isMuted;
  isCameraOffRef.current = isCameraOff;

  const stopTrackSafely = useCallback((track: MediaStreamTrack) => {
    intentionalStopTracksRef.current.add(track);
    track.stop();
  }, []);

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
      localStreamRef.current.getTracks().forEach((track) => stopTrackSafely(track));
      localStreamRef.current = null;
      setLocalStream(null);
    }
  }, [stopTrackSafely]);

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

      if (
        !window.isSecureContext &&
        window.location.hostname !== 'localhost' &&
        window.location.hostname !== '127.0.0.1'
      ) {
        setMediaError('Para abrir a câmera e o microfone no celular, acesse o link usando HTTPS.');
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

      stopLocalMedia();

      // 1. Try combined audio + video with ideal constraints
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: audioConstraint,
          video: videoConstraint,
        });
      } catch (err1) {
        lastError = err1;
        const err1Name =
          err1 && typeof err1 === 'object' && 'name' in err1 ? String((err1 as { name: string }).name) : '';
        // Only try relaxed combined constraints if the error wasn't an explicit permission block
        if (err1Name !== 'NotAllowedError' && err1Name !== 'PermissionDeniedError') {
          stream =
            (await tryGetUserMedia({
              audio: true,
              video: { facingMode: targetFacing },
            })) || (await tryGetUserMedia({ audio: true, video: true }));
        }
      }

      // 3. If combined capture failed OR missed a live track, acquire missing audio/video separately (audio FIRST for mobile stability)
      let videoError: unknown = null;
      let audioError: unknown = null;

      if (!stream) {
        let audioStream: MediaStream | null = null;
        let videoStream: MediaStream | null = null;

        try {
          audioStream = await navigator.mediaDevices.getUserMedia({
            audio: audioConstraint,
            video: false,
          });
        } catch (ea) {
          audioError = ea;
          const eaName =
            ea && typeof ea === 'object' && 'name' in ea ? String((ea as { name: string }).name) : '';
          if (eaName !== 'NotAllowedError' && eaName !== 'PermissionDeniedError') {
            audioStream = await tryGetUserMedia({ audio: true, video: false });
          }
        }

        try {
          videoStream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: videoConstraint,
          });
        } catch (ev) {
          videoError = ev;
          const evName =
            ev && typeof ev === 'object' && 'name' in ev ? String((ev as { name: string }).name) : '';
          if (evName !== 'NotAllowedError' && evName !== 'PermissionDeniedError') {
            videoStream =
              (await tryGetUserMedia({ audio: false, video: { facingMode: targetFacing } })) ||
              (await tryGetUserMedia({ audio: false, video: true }));
          }
        }

        const mergedTracks: MediaStreamTrack[] = [
          ...(audioStream ? audioStream.getAudioTracks() : []),
          ...(videoStream ? videoStream.getVideoTracks() : []),
        ];

        if (mergedTracks.length > 0) {
          stream = new MediaStream(mergedTracks);
          if (!audioStream && videoStream) {
            const errObj = audioError || lastError;
            const errName =
              errObj && typeof errObj === 'object' && 'name' in errObj
                ? String((errObj as { name: string }).name)
                : '';
            if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
              setMicPermissionBlocked(true);
            }
            setMediaError(formatMediaErrorMessage(errObj, 'audio'));
          } else if (!videoStream && audioStream) {
            setMicPermissionBlocked(false);
            setMediaError(formatMediaErrorMessage(videoError || lastError, 'video'));
          }
        } else {
          const errObj = audioError || videoError || lastError;
          const errName =
            errObj && typeof errObj === 'object' && 'name' in errObj
              ? String((errObj as { name: string }).name)
              : '';
          if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
            setMicPermissionBlocked(true);
          }
          setIsCameraOff(true);
          setIsMuted(true);
          setMediaError(formatMediaErrorMessage(errObj, 'both'));
        }
      } else {
        // Guard against browsers that return combined stream missing a live audio track
        const hasLiveAudio = stream.getAudioTracks().some((t) => t.readyState === 'live');
        if (!hasLiveAudio) {
          let fallbackAudioErr: unknown = null;
          let extraAudio: MediaStream | null = null;
          try {
            extraAudio = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint, video: false });
          } catch (e) {
            fallbackAudioErr = e;
            extraAudio = await tryGetUserMedia({ audio: true, video: false });
          }
          if (extraAudio) {
            extraAudio.getAudioTracks().forEach((t) => stream!.addTrack(t));
          } else {
            const errObj = fallbackAudioErr || lastError;
            const errName =
              errObj && typeof errObj === 'object' && 'name' in errObj
                ? String((errObj as { name: string }).name)
                : '';
            if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
              setMicPermissionBlocked(true);
            }
            setMediaError(formatMediaErrorMessage(errObj, 'audio'));
          }
        }
      }

      if (stream) {
        const hasAudio = stream.getAudioTracks().some((t) => t.readyState === 'live');
        const hasVideo = stream.getVideoTracks().some((t) => t.readyState === 'live');

        if (hasAudio) {
          setMicPermissionBlocked(false);
          setMicAttemptCount(0);
        }

        const nextMuted = hasAudio
          ? Boolean(opts?.preserveMuteState && isMutedRef.current)
          : true;
        const nextCameraOff = hasVideo
          ? Boolean(opts?.preserveCameraState && isCameraOffRef.current)
          : true;

        setIsMuted(nextMuted);
        setIsCameraOff(nextCameraOff);

        stream.getAudioTracks().forEach((t) => {
          t.enabled = !nextMuted;
          t.onended = () => {
            if (intentionalStopTracksRef.current.has(t)) return;
            if (localStreamRef.current === stream) {
              setIsMuted(true);
              setMicPermissionBlocked(true);
              setMediaError(
                'O sistema do aparelho ou aplicativo encerrou o microfone. Feche outros apps usando áudio ou copie o link e abra no Chrome/Safari.',
              );
            }
          };
        });
        stream.getVideoTracks().forEach((t) => {
          t.enabled = !nextCameraOff;
        });

        localStreamRef.current = stream;
        setLocalStream(stream);
      }

      await refreshDevices();
      isInitializingRef.current = false;
      setIsLoadingMedia(false);
      return stream;
    },
    [refreshDevices, stopLocalMedia],
  );

  const acquireVideoTrackOnly = useCallback(
    async (opts: { facing?: 'user' | 'environment'; deviceId?: string }): Promise<MediaStream | null> => {
      if (opts.deviceId) {
        const exactStream = await tryGetUserMedia({
          video: { deviceId: { exact: opts.deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        if (exactStream) return exactStream;
      }
      const targetFacing = opts.facing || facingModeRef.current;
      return (
        (await tryGetUserMedia({
          video: { facingMode: { exact: targetFacing }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        })) ||
        (await tryGetUserMedia({
          video: { facingMode: { ideal: targetFacing } },
          audio: false,
        })) ||
        (await tryGetUserMedia({ video: true, audio: false }))
      );
    },
    [],
  );

  const acquireAudioTrackOnly = useCallback(async (deviceId?: string): Promise<MediaStream | null> => {
    if (deviceId) {
      const exactStream = await tryGetUserMedia({
        audio: { deviceId: { exact: deviceId }, echoCancellation: true, noiseSuppression: true },
        video: false,
      });
      if (exactStream) return exactStream;
    }
    return (
      (await tryGetUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
        video: false,
      })) || (await tryGetUserMedia({ audio: true, video: false }))
    );
  }, []);

  const toggleMute = useCallback(async () => {
    const currentStream = localStreamRef.current;
    const audioTracks = currentStream?.getAudioTracks() || [];
    const hasLiveAudioTrack = audioTracks.some((t) => t.readyState === 'live');

    // Acquire microphone track independently WITHOUT stopping the active camera first
    if (!currentStream || !hasLiveAudioTrack) {
      setIsRequestingMic(true);
      setMicAttemptCount((c) => c + 1);
      try {
        const hasExplicitNonDefaultMic =
          !isMobileDevice() &&
          Boolean(selectedAudioInput) &&
          selectedAudioInput !== 'default' &&
          selectedAudioInput !== 'communications';

        const audioOnly =
          (hasExplicitNonDefaultMic
            ? await tryGetUserMedia({
                audio: { deviceId: { exact: selectedAudioInput }, echoCancellation: true },
                video: false,
              })
            : null) ||
          (await navigator.mediaDevices.getUserMedia({
            audio: true,
            video: false,
          }));

        const newAudioTrack = audioOnly.getAudioTracks()[0];
        if (newAudioTrack && newAudioTrack.readyState === 'live') {
          newAudioTrack.onended = () => {
            if (intentionalStopTracksRef.current.has(newAudioTrack)) return;
            if (localStreamRef.current?.getAudioTracks().includes(newAudioTrack)) {
              setIsMuted(true);
              setMicPermissionBlocked(true);
              setMediaError(
                'O sistema do aparelho ou aplicativo encerrou o microfone logo após abrir. Feche outros apps usando áudio ou copie o link e abra no Chrome/Safari.',
              );
            }
          };
          if (currentStream) {
            currentStream.getAudioTracks().forEach((t) => {
              currentStream.removeTrack(t);
              stopTrackSafely(t);
            });
            currentStream.addTrack(newAudioTrack);
            const refreshed = new MediaStream(currentStream.getTracks());
            localStreamRef.current = refreshed;
            setLocalStream(refreshed);
          } else {
            localStreamRef.current = audioOnly;
            setLocalStream(audioOnly);
          }
          setIsMuted(false);
          setMicPermissionBlocked(false);
          setMediaError(null);
          await refreshDevices();
          return;
        }
      } catch (err) {
        const errName =
          err && typeof err === 'object' && 'name' in err ? String((err as { name: string }).name) : '';

        let permState: PermissionState | 'unknown' = 'unknown';
        if (navigator.permissions?.query) {
          try {
            const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
            permState = status.state;
          } catch {
            // ignore unsupported permission query
          }
        }

        const definitelyBlocked = isMicrophoneBlockedByPolicy() || permState === 'denied';

        if (!definitelyBlocked) {
          // On some Android/WebView devices, opening audio after video is already running fails
          // unless both are requested together in one user-gesture getUserMedia call.
          const recovered = await initLocalMedia({
            audioDeviceId: selectedAudioInput || undefined,
            videoDeviceId: selectedVideoInput || undefined,
            preferredFacingMode: facingModeRef.current,
            preserveCameraState: true,
          });
          if (recovered && recovered.getAudioTracks().some((t) => t.readyState === 'live')) {
            setIsMuted(false);
            setMicPermissionBlocked(false);
            setMediaError(null);
            return;
          }
        }

        if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError' || permState === 'denied') {
          setMicPermissionBlocked(true);
        }
        setMediaError(formatMediaErrorMessage(err, 'audio'));
        return;
      } finally {
        setIsRequestingMic(false);
      }
    }

    setIsMuted((prev) => {
      const next = !prev;
      localStreamRef.current?.getAudioTracks().forEach((t) => {
        t.enabled = !next;
      });
      return next;
    });
  }, [initLocalMedia, refreshDevices, selectedAudioInput, selectedVideoInput, stopTrackSafely]);

  const toggleCamera = useCallback(async () => {
    const currentStream = localStreamRef.current;
    const videoTracks = currentStream?.getVideoTracks() || [];
    const hasLiveVideoTrack = videoTracks.some((t) => t.readyState === 'live');

    if (!currentStream || !hasLiveVideoTrack) {
      try {
        const videoOnly =
          (selectedVideoInput
            ? await tryGetUserMedia({
                video: { deviceId: { exact: selectedVideoInput }, width: { ideal: 1280 }, height: { ideal: 720 } },
                audio: false,
              })
            : null) ||
          (await navigator.mediaDevices.getUserMedia({
            video: { facingMode: facingModeRef.current },
            audio: false,
          }));
        const newVideoTrack = videoOnly.getVideoTracks()[0];
        if (newVideoTrack) {
          if (currentStream) {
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

    const currentStream = localStreamRef.current;
    const hasLiveAudio = Boolean(
      currentStream?.getAudioTracks().some((t) => t.readyState === 'live'),
    );

    if (currentStream && hasLiveAudio) {
      // Stop only old video tracks BEFORE acquiring rear/front camera (required on many mobile devices)
      currentStream.getVideoTracks().forEach((t) => {
        currentStream.removeTrack(t);
        t.stop();
      });
      const nextVideoStream = await acquireVideoTrackOnly({ facing: nextFacing });
      const newVideoTrack = nextVideoStream?.getVideoTracks()[0];
      if (newVideoTrack) {
        newVideoTrack.enabled = !isCameraOffRef.current;
        const merged = new MediaStream([...currentStream.getAudioTracks(), newVideoTrack]);
        localStreamRef.current = merged;
        setLocalStream(merged);
        setMediaError(null);
      } else {
        const audioOnly = new MediaStream(currentStream.getAudioTracks());
        localStreamRef.current = audioOnly;
        setLocalStream(audioOnly);
        setIsCameraOff(true);
        setMediaError('Não foi possível alternar para a outra câmera neste dispositivo.');
      }
      await refreshDevices();
      return;
    }

    await initLocalMedia({
      audioDeviceId: selectedAudioInput || undefined,
      preferredFacingMode: nextFacing,
      preserveMuteState: true,
    });
  }, [acquireVideoTrackOnly, initLocalMedia, refreshDevices, selectedAudioInput]);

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
      const currentStream = localStreamRef.current;
      const hasLiveVideo = Boolean(
        currentStream?.getVideoTracks().some((t) => t.readyState === 'live'),
      );

      if (currentStream && hasLiveVideo) {
        currentStream.getAudioTracks().forEach((t) => {
          currentStream.removeTrack(t);
          stopTrackSafely(t);
        });
        const nextAudioStream = await acquireAudioTrackOnly(deviceId);
        const newAudioTrack = nextAudioStream?.getAudioTracks()[0];
        if (newAudioTrack) {
          newAudioTrack.enabled = !isMutedRef.current;
          newAudioTrack.onended = () => {
            if (intentionalStopTracksRef.current.has(newAudioTrack)) return;
            if (localStreamRef.current?.getAudioTracks().includes(newAudioTrack)) {
              setIsMuted(true);
              setMicPermissionBlocked(true);
              setMediaError(
                'O microfone selecionado foi encerrado pelo aparelho. Tente novamente ou abra o link no Chrome/Safari.',
              );
            }
          };
          const merged = new MediaStream([newAudioTrack, ...currentStream.getVideoTracks()]);
          localStreamRef.current = merged;
          setLocalStream(merged);
          setMediaError(null);
        } else {
          const videoOnly = new MediaStream(currentStream.getVideoTracks());
          localStreamRef.current = videoOnly;
          setLocalStream(videoOnly);
          setIsMuted(true);
          setMediaError('Não foi possível ativar o microfone selecionado.');
        }
        await refreshDevices();
        return;
      }

      await initLocalMedia({
        audioDeviceId: deviceId,
        videoDeviceId: selectedVideoInput || undefined,
        preserveCameraState: true,
        preserveMuteState: true,
      });
    },
    [acquireAudioTrackOnly, initLocalMedia, refreshDevices, selectedVideoInput],
  );

  const changeVideoInput = useCallback(
    async (deviceId: string) => {
      setSelectedVideoInput(deviceId);
      const currentStream = localStreamRef.current;
      const hasLiveAudio = Boolean(
        currentStream?.getAudioTracks().some((t) => t.readyState === 'live'),
      );

      if (currentStream && hasLiveAudio) {
        currentStream.getVideoTracks().forEach((t) => {
          currentStream.removeTrack(t);
          t.stop();
        });
        const nextVideoStream = await acquireVideoTrackOnly({ deviceId });
        const newVideoTrack = nextVideoStream?.getVideoTracks()[0];
        if (newVideoTrack) {
          newVideoTrack.enabled = !isCameraOffRef.current;
          const merged = new MediaStream([...currentStream.getAudioTracks(), newVideoTrack]);
          localStreamRef.current = merged;
          setLocalStream(merged);
          setMediaError(null);
        } else {
          const audioOnly = new MediaStream(currentStream.getAudioTracks());
          localStreamRef.current = audioOnly;
          setLocalStream(audioOnly);
          setIsCameraOff(true);
          setMediaError('Não foi possível abrir a câmera selecionada.');
        }
        await refreshDevices();
        return;
      }

      await initLocalMedia({
        audioDeviceId: selectedAudioInput || undefined,
        videoDeviceId: deviceId,
        preserveMuteState: true,
      });
    },
    [acquireVideoTrackOnly, initLocalMedia, refreshDevices, selectedAudioInput],
  );

  // Automatically retry microphone acquisition when user returns from OS/browser Settings or grants permission
  useEffect(() => {
    if (!micPermissionBlocked) return;

    let permStatus: PermissionStatus | null = null;
    let active = true;

    const tryAutoAcquireMic = async () => {
      if (!active) return;
      const current = localStreamRef.current;
      if (current?.getAudioTracks().some((t) => t.readyState === 'live')) return;
      const audioOnly = await tryGetUserMedia({ audio: true, video: false });
      if (!audioOnly || !active) return;
      const newTrack = audioOnly.getAudioTracks()[0];
      if (!newTrack) return;
      if (current) {
        current.getAudioTracks().forEach((t) => {
          current.removeTrack(t);
          t.stop();
        });
        current.addTrack(newTrack);
        const refreshed = new MediaStream(current.getTracks());
        localStreamRef.current = refreshed;
        setLocalStream(refreshed);
      } else {
        localStreamRef.current = audioOnly;
        setLocalStream(audioOnly);
      }
      setIsMuted(false);
      setMicPermissionBlocked(false);
      setMediaError(null);
      await refreshDevices();
    };

    const handleReturn = () => {
      if (document.visibilityState === 'visible') {
        void tryAutoAcquireMic();
      }
    };

    window.addEventListener('focus', handleReturn);
    document.addEventListener('visibilitychange', handleReturn);

    if (navigator.permissions?.query) {
      void navigator.permissions
        .query({ name: 'microphone' as PermissionName })
        .then((status) => {
          if (!active) return;
          permStatus = status;
          if (status.state === 'granted') {
            void tryAutoAcquireMic();
          }
          status.onchange = () => {
            if (status.state === 'granted') {
              void tryAutoAcquireMic();
            }
          };
        })
        .catch(() => {});
    }

    return () => {
      active = false;
      window.removeEventListener('focus', handleReturn);
      document.removeEventListener('visibilitychange', handleReturn);
      if (permStatus) {
        permStatus.onchange = null;
      }
    };
  }, [micPermissionBlocked, refreshDevices]);

  const forceMute = useCallback(() => {
    isMutedRef.current = true;
    setIsMuted(true);
    localStreamRef.current?.getAudioTracks().forEach((t) => {
      t.enabled = false;
    });
  }, []);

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
  };
}
