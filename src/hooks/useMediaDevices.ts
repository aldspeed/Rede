import { useCallback, useEffect, useRef, useState } from 'react';

export interface MediaDeviceLists {
  audioInputs: MediaDeviceInfo[];
  videoInputs: MediaDeviceInfo[];
  audioOutputs: MediaDeviceInfo[];
}

export function useMediaDevices() {
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [isCameraOff, setIsCameraOff] = useState(false);
  const [isMirrorEnabled, setIsMirrorEnabled] = useState(true);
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
  const isMutedRef = useRef(isMuted);
  const isCameraOffRef = useRef(isCameraOff);
  const isInitializingRef = useRef(false);

  isMutedRef.current = isMuted;
  isCameraOffRef.current = isCameraOff;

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
    async (opts?: { audioDeviceId?: string; videoDeviceId?: string }) => {
      if (isInitializingRef.current) return localStreamRef.current;
      if (!navigator.mediaDevices?.getUserMedia) {
        setMediaError('Este navegador não oferece suporte à captura de câmera e microfone.');
        setIsCameraOff(true);
        setIsMuted(true);
        return null;
      }

      isInitializingRef.current = true;
      setIsLoadingMedia(true);
      setMediaError(null);

      const audioConstraint: MediaTrackConstraints | boolean = opts?.audioDeviceId
        ? { deviceId: { exact: opts.audioDeviceId }, echoCancellation: true, noiseSuppression: true }
        : { echoCancellation: true, noiseSuppression: true };

      const videoConstraint: MediaTrackConstraints | boolean = opts?.videoDeviceId
        ? { deviceId: { exact: opts.videoDeviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { width: { ideal: 1280 }, height: { ideal: 720 } };

      let stream: MediaStream | null = null;

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: audioConstraint,
          video: videoConstraint,
        });
      } catch {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: audioConstraint,
            video: false,
          });
          setIsCameraOff(true);
          setMediaError('Câmera indisponível ou sem permissão. Áudio conectado.');
        } catch {
          setIsCameraOff(true);
          setIsMuted(true);
          setMediaError(
            'Não foi possível acessar câmera ou microfone. Você ainda pode participar como ouvinte e usar o chat.',
          );
        }
      }

      if (stream) {
        stopLocalMedia();
        stream.getAudioTracks().forEach((t) => {
          t.enabled = !isMutedRef.current;
        });
        stream.getVideoTracks().forEach((t) => {
          t.enabled = !isCameraOffRef.current;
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

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      if (localStreamRef.current) {
        localStreamRef.current.getAudioTracks().forEach((t) => {
          t.enabled = !next;
        });
      }
      return next;
    });
  }, []);

  const toggleCamera = useCallback(async () => {
    if (!localStreamRef.current) {
      const s = await initLocalMedia({
        audioDeviceId: selectedAudioInput || undefined,
        videoDeviceId: selectedVideoInput || undefined,
      });
      if (s && s.getVideoTracks().length > 0) {
        setIsCameraOff(false);
      }
      return;
    }

    const videoTracks = localStreamRef.current.getVideoTracks();
    if (videoTracks.length === 0) {
      try {
        const extra = await navigator.mediaDevices.getUserMedia({
          video: selectedVideoInput
            ? { deviceId: { exact: selectedVideoInput }, width: { ideal: 1280 }, height: { ideal: 720 } }
            : { width: { ideal: 1280 }, height: { ideal: 720 } },
        });
        const newTrack = extra.getVideoTracks()[0];
        if (newTrack) {
          localStreamRef.current.addTrack(newTrack);
          setLocalStream(new MediaStream(localStreamRef.current.getTracks()));
          setIsCameraOff(false);
          setMediaError(null);
          return;
        }
      } catch {
        setMediaError('Nenhuma câmera disponível ou permissão negada.');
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
  }, [initLocalMedia, selectedAudioInput, selectedVideoInput]);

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
