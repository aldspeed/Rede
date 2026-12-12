import { useEffect, useMemo, useRef, useState } from 'react';
import { FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision';
import { BACKGROUND_OPTIONS } from '../utils/backgrounds';

interface UseVirtualBackgroundOptions {
  rawStream: MediaStream | null;
  isCameraOff: boolean;
  backgroundId: string;
  customImageUrl: string | null;
}

const TARGET_FPS = 24;
const FRAME_INTERVAL_MS = Math.round(1000 / TARGET_FPS);

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function useVirtualBackground({
  rawStream,
  isCameraOff,
  backgroundId,
  customImageUrl,
}: UseVirtualBackgroundOptions) {
  const [processedVideoTrack, setProcessedVideoTrack] = useState<MediaStreamTrack | null>(null);
  const [isInitializingBg, setIsInitializingBg] = useState(false);
  const [bgError, setBgError] = useState<string | null>(null);

  const segmenterPromiseRef = useRef<Promise<ImageSegmenter> | null>(null);
  const invertMaskRef = useRef<boolean>(false);
  const backgroundIdRef = useRef<string>(backgroundId);
  const bgImageRef = useRef<HTMLImageElement | null>(null);
  const bgImageReadyRef = useRef<boolean>(false);

  backgroundIdRef.current = backgroundId;

  const activeOption = useMemo(() => {
    if (backgroundId === 'custom' && customImageUrl) {
      return { id: 'custom', label: 'Fundo personalizado', mode: 'custom' as const, imageUrl: customImageUrl };
    }
    return BACKGROUND_OPTIONS.find((o) => o.id === backgroundId) || BACKGROUND_OPTIONS[0];
  }, [backgroundId, customImageUrl]);

  const liveRawVideoTrack = useMemo(() => {
    if (!rawStream || isCameraOff) return null;
    return rawStream.getVideoTracks().find((t) => t.readyState === 'live') || null;
  }, [rawStream, isCameraOff]);

  const isEffectEnabled = Boolean(activeOption.mode !== 'none' && liveRawVideoTrack);

  // Preload active background image whenever selection changes without tearing down canvas stream
  useEffect(() => {
    const url = activeOption.imageUrl;
    if (!url) {
      bgImageRef.current = null;
      bgImageReadyRef.current = false;
      return;
    }

    let cancelled = false;
    bgImageReadyRef.current = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (!cancelled) {
        bgImageRef.current = img;
        bgImageReadyRef.current = true;
      }
    };
    img.onerror = () => {
      if (!cancelled) {
        bgImageRef.current = null;
        bgImageReadyRef.current = false;
      }
    };
    img.src = url;

    return () => {
      cancelled = true;
    };
  }, [activeOption.imageUrl]);

  useEffect(() => {
    if (!isEffectEnabled || !liveRawVideoTrack) {
      setProcessedVideoTrack(null);
      setIsInitializingBg(false);
      return;
    }

    const rawVideoTrack = liveRawVideoTrack;

    let active = true;
    let rafId = 0;
    let lastProcessedMs = 0;
    let lastTimestamp = -1;

    setBgError(null);
    setIsInitializingBg(true);

    const sourceVideo = document.createElement('video');
    sourceVideo.muted = true;
    sourceVideo.playsInline = true;
    sourceVideo.autoplay = true;
    sourceVideo.srcObject = new MediaStream([rawVideoTrack]);

    const outputCanvas = document.createElement('canvas');
    const personCanvas = document.createElement('canvas');
    const maskCanvas = document.createElement('canvas');
    const blurCanvas = document.createElement('canvas');

    const outputCtx = outputCanvas.getContext('2d', { alpha: false });
    const personCtx = personCanvas.getContext('2d');
    const maskCtx = maskCanvas.getContext('2d');
    const blurCtx = blurCanvas.getContext('2d', { alpha: false });

    if (!outputCtx || !personCtx || !maskCtx || !blurCtx || !outputCanvas.captureStream) {
      setBgError('Seu navegador não suporta ambientes virtuais em vídeo.');
      setIsInitializingBg(false);
      return;
    }

    let maskImageData: ImageData | null = null;
    let capturedTrack: MediaStreamTrack | null = null;

    const getOrCreateSegmenter = async (): Promise<ImageSegmenter> => {
      if (!segmenterPromiseRef.current) {
        segmenterPromiseRef.current = (async () => {
          const vision = await FilesetResolver.forVisionTasks('/mediapipe/wasm');
          let seg: ImageSegmenter;
          try {
            seg = await ImageSegmenter.createFromOptions(vision, {
              baseOptions: {
                modelAssetPath: '/mediapipe/selfie_segmenter.tflite',
                delegate: 'GPU',
              },
              runningMode: 'VIDEO',
              outputCategoryMask: false,
              outputConfidenceMasks: true,
            });
          } catch {
            seg = await ImageSegmenter.createFromOptions(vision, {
              baseOptions: {
                modelAssetPath: '/mediapipe/selfie_segmenter.tflite',
                delegate: 'CPU',
              },
              runningMode: 'VIDEO',
              outputCategoryMask: false,
              outputConfidenceMasks: true,
            });
          }
          const labels = seg.getLabels().map((l) => l.toLowerCase());
          invertMaskRef.current = labels[0] === 'background';
          return seg;
        })().catch((err) => {
          segmenterPromiseRef.current = null;
          throw err;
        });
      }
      return segmenterPromiseRef.current;
    };

    const startPipeline = async () => {
      try {
        await sourceVideo.play().catch(() => {});
        const segmenter = await getOrCreateSegmenter();
        if (!active) return;

        const isMobile = /Android|iPhone|iPad|iPod|Mobi/i.test(navigator.userAgent || '');
        const maxOutW = isMobile ? 720 : 1280;
        const maxOutH = isMobile ? 540 : 720;

        const syncDimensions = () => {
          const vw = sourceVideo.videoWidth || 640;
          const vh = sourceVideo.videoHeight || 360;
          const scale = Math.min(1, maxOutW / vw, maxOutH / vh);
          const targetW = Math.max(2, Math.round((vw * scale) / 2) * 2);
          const targetH = Math.max(2, Math.round((vh * scale) / 2) * 2);
          if (outputCanvas.width !== targetW || outputCanvas.height !== targetH) {
            outputCanvas.width = targetW;
            outputCanvas.height = targetH;
            personCanvas.width = targetW;
            personCanvas.height = targetH;
          }
          return { w: targetW, h: targetH };
        };

        syncDimensions();
        const stream = outputCanvas.captureStream(TARGET_FPS);
        capturedTrack = stream.getVideoTracks()[0] || null;
        if (!capturedTrack) {
          throw new Error('Falha ao capturar fluxo de vídeo.');
        }

        setProcessedVideoTrack(capturedTrack);
        setIsInitializingBg(false);

        const renderFrame = (nowMs: number) => {
          if (!active) return;
          rafId = window.requestAnimationFrame(renderFrame);

          if (sourceVideo.readyState < 2 || sourceVideo.videoWidth === 0) return;
          if (nowMs - lastProcessedMs < FRAME_INTERVAL_MS) return;
          lastProcessedMs = nowMs;

          const { w, h } = syncDimensions();
          const modeId = backgroundIdRef.current;

          const ts = Math.max(lastTimestamp + 1, Math.floor(performance.now()));
          lastTimestamp = ts;

          let result: ReturnType<ImageSegmenter['segmentForVideo']> | null = null;
          try {
            result = segmenter.segmentForVideo(sourceVideo, ts);
            const mask = result.confidenceMasks?.[0];

            if (!mask) {
              outputCtx.drawImage(sourceVideo, 0, 0, w, h);
              return;
            }

            if (maskCanvas.width !== mask.width || maskCanvas.height !== mask.height) {
              maskCanvas.width = mask.width;
              maskCanvas.height = mask.height;
              maskImageData = maskCtx.createImageData(mask.width, mask.height);
            }

            if (maskImageData) {
              const floats = mask.getAsFloat32Array();
              const pixels = maskImageData.data;
              const invert = invertMaskRef.current;
              const len = floats.length;
              for (let i = 0; i < len; i += 1) {
                const rawScore = invert ? 1 - floats[i] : floats[i];
                const alpha = Math.round(smoothstep(0.32, 0.72, rawScore) * 255);
                const px = i * 4;
                pixels[px] = 255;
                pixels[px + 1] = 255;
                pixels[px + 2] = 255;
                pixels[px + 3] = alpha;
              }
              maskCtx.putImageData(maskImageData, 0, 0);
            }

            // 1. Cut out the foreground person into personCanvas
            personCtx.save();
            personCtx.globalCompositeOperation = 'copy';
            if ('filter' in personCtx) {
              personCtx.filter = 'blur(1.5px)';
            }
            personCtx.drawImage(maskCanvas, 0, 0, w, h);
            if ('filter' in personCtx) {
              personCtx.filter = 'none';
            }
            personCtx.globalCompositeOperation = 'source-in';
            personCtx.drawImage(sourceVideo, 0, 0, w, h);
            personCtx.restore();

            // 2. Render background onto outputCanvas
            outputCtx.save();
            outputCtx.globalCompositeOperation = 'source-over';

            if (modeId === 'blur-light' || modeId === 'blur-strong') {
              const downScale = modeId === 'blur-strong' ? 18 : 8;
              const bw = Math.max(16, Math.round(w / downScale));
              const bh = Math.max(9, Math.round(h / downScale));
              if (blurCanvas.width !== bw || blurCanvas.height !== bh) {
                blurCanvas.width = bw;
                blurCanvas.height = bh;
              }
              blurCtx.imageSmoothingEnabled = true;
              blurCtx.drawImage(sourceVideo, 0, 0, bw, bh);

              outputCtx.imageSmoothingEnabled = true;
              if ('filter' in outputCtx) {
                outputCtx.filter = modeId === 'blur-strong' ? 'blur(12px)' : 'blur(5px)';
              }
              outputCtx.drawImage(blurCanvas, 0, 0, w, h);
              if ('filter' in outputCtx) {
                outputCtx.filter = 'none';
              }
            } else if (bgImageReadyRef.current && bgImageRef.current) {
              const bgImg = bgImageRef.current;
              const imgRatio = bgImg.naturalWidth / Math.max(1, bgImg.naturalHeight);
              const canvasRatio = w / h;
              let drawW = w;
              let drawH = h;
              let drawX = 0;
              let drawY = 0;
              if (imgRatio > canvasRatio) {
                drawH = h;
                drawW = h * imgRatio;
                drawX = (w - drawW) / 2;
              } else {
                drawW = w;
                drawH = w / imgRatio;
                drawY = (h - drawH) / 2;
              }
              outputCtx.drawImage(bgImg, drawX, drawY, drawW, drawH);
            } else {
              // Brief fallback gradient while selected background image finishes decoding
              const grad = outputCtx.createLinearGradient(0, 0, w, h);
              grad.addColorStop(0, '#0f172a');
              grad.addColorStop(1, '#1e293b');
              outputCtx.fillStyle = grad;
              outputCtx.fillRect(0, 0, w, h);
            }

            // 3. Draw person foreground over background
            outputCtx.drawImage(personCanvas, 0, 0, w, h);
            outputCtx.restore();
          } catch {
            outputCtx.drawImage(sourceVideo, 0, 0, w, h);
          } finally {
            if (result) {
              result.close();
            }
          }
        };

        rafId = window.requestAnimationFrame(renderFrame);
      } catch {
        if (!active) return;
        setBgError('Não foi possível ativar o fundo virtual neste dispositivo.');
        setIsInitializingBg(false);
        setProcessedVideoTrack(null);
      }
    };

    void startPipeline();

    return () => {
      active = false;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
      if (capturedTrack) {
        capturedTrack.stop();
      }
      sourceVideo.srcObject = null;
    };
  }, [isEffectEnabled, liveRawVideoTrack]);

  // Combine processed video track (when ready) with existing raw audio tracks
  const effectiveStream = useMemo(() => {
    if (!rawStream) return null;
    if (!isEffectEnabled || !processedVideoTrack || processedVideoTrack.readyState !== 'live') {
      return rawStream;
    }
    return new MediaStream([...rawStream.getAudioTracks(), processedVideoTrack]);
  }, [isEffectEnabled, processedVideoTrack, rawStream]);

  return {
    effectiveStream,
    isInitializingBg,
    bgError,
  };
}
