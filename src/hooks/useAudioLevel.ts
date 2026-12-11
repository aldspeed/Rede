import { useEffect, useState } from 'react';

export function useAudioLevel(stream: MediaStream | null, isMuted: boolean): {
  level: number;
  isSpeaking: boolean;
} {
  const [level, setLevel] = useState(0);

  useEffect(() => {
    if (!stream || isMuted) {
      setLevel(0);
      return;
    }

    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0 || !audioTracks.some((t) => t.enabled && t.readyState === 'live')) {
      setLevel(0);
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    let animationId = 0;
    let audioCtx: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let analyser: AnalyserNode | null = null;

    try {
      audioCtx = new AudioCtx();
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.7;

      const audioOnlyStream = new MediaStream(audioTracks);
      source = audioCtx.createMediaStreamSource(audioOnlyStream);
      source.connect(analyser);

      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      let lastUpdate = 0;

      const tick = (now: number) => {
        if (analyser && now - lastUpdate > 90) {
          analyser.getByteFrequencyData(dataArray);
          let sum = 0;
          for (let i = 0; i < dataArray.length; i += 1) {
            sum += dataArray[i];
          }
          const avg = sum / dataArray.length;
          const normalized = Math.min(1, Math.max(0, (avg - 6) / 55));
          setLevel(normalized);
          lastUpdate = now;
        }
        animationId = requestAnimationFrame(tick);
      };

      animationId = requestAnimationFrame(tick);
    } catch {
      setLevel(0);
    }

    return () => {
      if (animationId) cancelAnimationFrame(animationId);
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
    level,
    isSpeaking: !isMuted && level > 0.14,
  };
}
