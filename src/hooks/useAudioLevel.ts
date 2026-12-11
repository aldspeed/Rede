import { useEffect, useRef, useState } from 'react';

const IS_MOBILE_BROWSER =
  typeof navigator !== 'undefined' &&
  (/Android|iPhone|iPad|iPod|Mobi|\bwv\b|WebView|Capacitor|Cordova/i.test(navigator.userAgent) ||
    (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1));

export function useAudioLevel(stream: MediaStream | null, isMuted: boolean): {
  level: number;
  isSpeaking: boolean;
} {
  const [quantizedLevel, setQuantizedLevel] = useState(0);
  const lastQuantizedRef = useRef(0);

  useEffect(() => {
    if (!stream || isMuted) {
      if (lastQuantizedRef.current !== 0) {
        lastQuantizedRef.current = 0;
        setQuantizedLevel(0);
      }
      return;
    }

    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0 || !audioTracks.some((t) => t.enabled && t.readyState === 'live')) {
      if (lastQuantizedRef.current !== 0) {
        lastQuantizedRef.current = 0;
        setQuantizedLevel(0);
      }
      return;
    }

    // Avoid attaching Web Audio AudioContext to live MediaStreamTracks on mobile browsers,
    // which can disrupt hardware AEC/AudioRecord sessions during WebRTC calls.
    if (IS_MOBILE_BROWSER) {
      if (lastQuantizedRef.current !== 0.5) {
        lastQuantizedRef.current = 0.5;
        setQuantizedLevel(0.5);
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    let intervalId = 0;
    let audioCtx: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let analyser: AnalyserNode | null = null;
    let resumeHandler: (() => void) | null = null;

    try {
      audioCtx = new AudioCtx();
      const tryResume = () => {
        if (audioCtx && audioCtx.state === 'suspended') {
          void audioCtx.resume().catch(() => {});
        }
      };
      if (audioCtx.state === 'suspended') {
        tryResume();
        resumeHandler = () => {
          tryResume();
          if (audioCtx && audioCtx.state === 'running' && resumeHandler) {
            window.removeEventListener('pointerdown', resumeHandler);
            window.removeEventListener('touchstart', resumeHandler);
            window.removeEventListener('keydown', resumeHandler);
            resumeHandler = null;
          }
        };
        window.addEventListener('pointerdown', resumeHandler, { passive: true });
        window.addEventListener('touchstart', resumeHandler, { passive: true });
        window.addEventListener('keydown', resumeHandler, { passive: true });
      }
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.65;

      const audioOnlyStream = new MediaStream(audioTracks);
      source = audioCtx.createMediaStreamSource(audioOnlyStream);
      source.connect(analyser);

      const dataArray = new Uint8Array(analyser.frequencyBinCount);

      intervalId = window.setInterval(() => {
        if (!analyser) return;
        analyser.getByteFrequencyData(dataArray);
        let sum = 0;
        for (let i = 0; i < dataArray.length; i += 1) {
          sum += dataArray[i];
        }
        const avg = sum / dataArray.length;
        const normalized = Math.min(1, Math.max(0, (avg - 8) / 52));
        // Quantize to 5 discrete steps (0, 0.25, 0.5, 0.75, 1) to avoid redundant re-renders
        const stepped = normalized < 0.12 ? 0 : Math.ceil(normalized * 4) / 4;
        if (stepped !== lastQuantizedRef.current) {
          lastQuantizedRef.current = stepped;
          setQuantizedLevel(stepped);
        }
      }, 160);
    } catch {
      if (lastQuantizedRef.current !== 0) {
        lastQuantizedRef.current = 0;
        setQuantizedLevel(0);
      }
    }

    return () => {
      if (intervalId) window.clearInterval(intervalId);
      if (resumeHandler) {
        window.removeEventListener('pointerdown', resumeHandler);
        window.removeEventListener('touchstart', resumeHandler);
        window.removeEventListener('keydown', resumeHandler);
      }
      try {
        source?.disconnect();
        analyser?.disconnect();
        if (audioCtx && audioCtx.state !== 'closed') {
          void audioCtx.close();
        }
      } catch {
        // ignore cleanup errors
      }
    };
  }, [stream, isMuted]);

  return {
    level: quantizedLevel,
    isSpeaking: !IS_MOBILE_BROWSER && !isMuted && quantizedLevel >= 0.25,
  };
}
