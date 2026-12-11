import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  CaptionEvent,
  ChatMessage,
  ClientWsMessage,
  Participant,
  ReactionEvent,
  ServerWsMessage,
} from '../types/meeting';

const ICE_SERVERS: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

interface PeerState {
  pc: RTCPeerConnection;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isPolite: boolean;
  pendingCandidates: RTCIceCandidateInit[];
}

interface UseMeetingRoomOptions {
  roomCode: string;
  participantId: string;
  displayName: string;
  avatarColor: string;
  localStream: MediaStream | null;
  screenStream: MediaStream | null;
  isMuted: boolean;
  isCameraOff: boolean;
  handRaised: boolean;
  enabled: boolean;
}

export function useMeetingRoom({
  roomCode,
  participantId,
  displayName,
  avatarColor,
  localStream,
  screenStream,
  isMuted,
  isCameraOff,
  handRaised,
  enabled,
}: UseMeetingRoomOptions) {
  const [connectionState, setConnectionState] = useState<'connecting' | 'connected' | 'reconnecting'>('connecting');
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [reactions, setReactions] = useState<ReactionEvent[]>([]);
  const [captions, setCaptions] = useState<CaptionEvent[]>([]);
  const [captionsEnabled, setCaptionsEnabled] = useState(false);
  const [captionsSupported, setCaptionsSupported] = useState(true);
  const [serverError, setServerError] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const peersRef = useRef<Map<string, PeerState>>(new Map());
  const localStreamRef = useRef<MediaStream | null>(localStream);
  const screenStreamRef = useRef<MediaStream | null>(screenStream);
  const mediaFlagsRef = useRef({ isMuted, isCameraOff, handRaised });
  const identityRef = useRef({ displayName, avatarColor });
  const reconnectTimerRef = useRef<number | null>(null);
  const isUnmountedRef = useRef(false);

  localStreamRef.current = localStream;
  screenStreamRef.current = screenStream;
  mediaFlagsRef.current = { isMuted, isCameraOff, handRaised };
  identityRef.current = { displayName, avatarColor };

  const sendWs = useCallback((msg: ClientWsMessage) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(msg));
    }
  }, []);

  const attachLocalTracksToPeer = useCallback((pc: RTCPeerConnection) => {
    const activeVideoTrack =
      screenStreamRef.current?.getVideoTracks()[0] ||
      localStreamRef.current?.getVideoTracks()[0] ||
      null;
    const activeAudioTrack = localStreamRef.current?.getAudioTracks()[0] || null;

    const senders = pc.getSenders();
    const audioSender = senders.find((s) => s.track?.kind === 'audio');
    const videoSender = senders.find((s) => s.track?.kind === 'video');

    if (activeAudioTrack) {
      if (audioSender) {
        void audioSender.replaceTrack(activeAudioTrack);
      } else {
        pc.addTrack(activeAudioTrack, localStreamRef.current!);
      }
    }

    if (activeVideoTrack) {
      const ownerStream = screenStreamRef.current?.getVideoTracks()[0]
        ? screenStreamRef.current
        : localStreamRef.current!;
      if (videoSender) {
        void videoSender.replaceTrack(activeVideoTrack);
      } else {
        pc.addTrack(activeVideoTrack, ownerStream);
      }
    }
  }, []);

  const closePeer = useCallback((remoteId: string) => {
    const peer = peersRef.current.get(remoteId);
    if (peer) {
      try {
        peer.pc.onicecandidate = null;
        peer.pc.ontrack = null;
        peer.pc.onnegotiationneeded = null;
        peer.pc.close();
      } catch {
        // ignore
      }
      peersRef.current.delete(remoteId);
    }
    setRemoteStreams((prev) => {
      if (!(remoteId in prev)) return prev;
      const copy = { ...prev };
      delete copy[remoteId];
      return copy;
    });
  }, []);

  const getOrCreatePeer = useCallback(
    (remoteId: string): PeerState => {
      const existing = peersRef.current.get(remoteId);
      if (existing) return existing;

      const pc = new RTCPeerConnection(ICE_SERVERS);
      const isPolite = participantId < remoteId;
      const peerState: PeerState = {
        pc,
        makingOffer: false,
        ignoreOffer: false,
        isPolite,
        pendingCandidates: [],
      };
      peersRef.current.set(remoteId, peerState);

      attachLocalTracksToPeer(pc);

      pc.ontrack = (event) => {
        const stream = event.streams[0] || new MediaStream([event.track]);
        setRemoteStreams((prev) => {
          const prevStream = prev[remoteId];
          if (prevStream) {
            const updated = new MediaStream(prevStream.getTracks().filter((t) => t.kind !== event.track.kind));
            updated.addTrack(event.track);
            return { ...prev, [remoteId]: updated };
          }
          return { ...prev, [remoteId]: stream };
        });
      };

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          sendWs({
            type: 'webrtc:ice-candidate',
            targetId: remoteId,
            candidate: event.candidate.toJSON(),
          });
        }
      };

      pc.onnegotiationneeded = async () => {
        try {
          peerState.makingOffer = true;
          await pc.setLocalDescription();
          if (pc.localDescription) {
            sendWs({
              type: 'webrtc:offer',
              targetId: remoteId,
              sdp: pc.localDescription,
            });
          }
        } catch {
          // ignore negotiation race
        } finally {
          peerState.makingOffer = false;
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed') {
          pc.restartIce();
        }
      };

      return peerState;
    },
    [attachLocalTracksToPeer, participantId, sendWs],
  );

  // Sync localStream / screenStream updates across existing peers
  useEffect(() => {
    if (!enabled) return;
    for (const [remoteId, peer] of peersRef.current.entries()) {
      const pc = peer.pc;
      const activeVideoTrack =
        screenStream?.getVideoTracks()[0] || localStream?.getVideoTracks()[0] || null;
      const activeAudioTrack = localStream?.getAudioTracks()[0] || null;

      const senders = pc.getSenders();
      const audioSender = senders.find((s) => s.track?.kind === 'audio');
      const videoSender = senders.find((s) => s.track?.kind === 'video');

      if (activeAudioTrack) {
        if (audioSender) {
          if (audioSender.track !== activeAudioTrack) {
            void audioSender.replaceTrack(activeAudioTrack);
          }
        } else if (localStream) {
          pc.addTrack(activeAudioTrack, localStream);
        }
      }

      if (activeVideoTrack) {
        const ownerStream = screenStream?.getVideoTracks()[0] ? screenStream : localStream!;
        if (videoSender) {
          if (videoSender.track !== activeVideoTrack) {
            void videoSender.replaceTrack(activeVideoTrack);
          }
        } else if (ownerStream) {
          pc.addTrack(activeVideoTrack, ownerStream);
        }
      }

      // If no tracks were present initially and we just added tracks, onnegotiationneeded fires automatically
      void remoteId;
    }
  }, [enabled, localStream, screenStream]);

  // Sync media flags (mute, camera off, screen sharing, hand raised) to server
  useEffect(() => {
    if (!enabled) return;
    sendWs({
      type: 'media:update',
      isMuted,
      isCameraOff,
      isScreenSharing: Boolean(screenStream),
      handRaised,
    });
  }, [enabled, handRaised, isCameraOff, isMuted, screenStream, sendWs]);

  // Connect WebSocket
  useEffect(() => {
    if (!enabled || !roomCode) return;
    isUnmountedRef.current = false;

    const connect = () => {
      if (isUnmountedRef.current) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        setConnectionState('connected');
        setServerError(null);
        ws.send(
          JSON.stringify({
            type: 'join',
            roomCode,
            participant: {
              id: participantId,
              name: identityRef.current.displayName || 'Convidado',
              isMuted: mediaFlagsRef.current.isMuted,
              isCameraOff: mediaFlagsRef.current.isCameraOff,
              isScreenSharing: Boolean(screenStreamRef.current),
              handRaised: mediaFlagsRef.current.handRaised,
              avatarColor: identityRef.current.avatarColor,
            },
          } satisfies ClientWsMessage),
        );
      };

      ws.onmessage = async (event) => {
        let msg: ServerWsMessage;
        try {
          msg = JSON.parse(event.data as string) as ServerWsMessage;
        } catch {
          return;
        }

        if (msg.type === 'room:state') {
          setParticipants(msg.participants);
          setMessages(msg.messages);

          const activeIds = new Set(msg.participants.map((p) => p.id));
          for (const existingPeerId of Array.from(peersRef.current.keys())) {
            if (!activeIds.has(existingPeerId)) {
              closePeer(existingPeerId);
            }
          }

          for (const p of msg.participants) {
            if (p.id === participantId) continue;
            const peer = getOrCreatePeer(p.id);
            if (participantId > p.id && peer.pc.signalingState === 'stable') {
              try {
                peer.makingOffer = true;
                const offer = await peer.pc.createOffer();
                await peer.pc.setLocalDescription(offer);
                if (peer.pc.localDescription) {
                  sendWs({
                    type: 'webrtc:offer',
                    targetId: p.id,
                    sdp: peer.pc.localDescription,
                  });
                }
              } catch {
                // ignore
              } finally {
                peer.makingOffer = false;
              }
            }
          }
          return;
        }

        if (msg.type === 'participant:joined') {
          setParticipants((prev) => {
            if (prev.some((p) => p.id === msg.participant.id)) {
              return prev.map((p) => (p.id === msg.participant.id ? msg.participant : p));
            }
            return [...prev, msg.participant];
          });
          if (msg.participant.id !== participantId) {
            const peer = getOrCreatePeer(msg.participant.id);
            if (participantId > msg.participant.id && peer.pc.signalingState === 'stable') {
              try {
                peer.makingOffer = true;
                const offer = await peer.pc.createOffer();
                await peer.pc.setLocalDescription(offer);
                if (peer.pc.localDescription) {
                  sendWs({
                    type: 'webrtc:offer',
                    targetId: msg.participant.id,
                    sdp: peer.pc.localDescription,
                  });
                }
              } catch {
                // ignore
              } finally {
                peer.makingOffer = false;
              }
            }
          }
          return;
        }

        if (msg.type === 'participant:updated') {
          setParticipants((prev) =>
            prev.map((p) => (p.id === msg.participant.id ? msg.participant : p)),
          );
          return;
        }

        if (msg.type === 'participant:left') {
          setParticipants((prev) => prev.filter((p) => p.id !== msg.participantId));
          closePeer(msg.participantId);
          return;
        }

        if (msg.type === 'chat:message') {
          setMessages((prev) => {
            if (prev.some((m) => m.id === msg.message.id)) return prev;
            return [...prev, msg.message];
          });
          return;
        }

        if (msg.type === 'reaction:event') {
          setReactions((prev) => [...prev.slice(-14), msg.reaction]);
          window.setTimeout(() => {
            setReactions((prev) => prev.filter((r) => r.id !== msg.reaction.id));
          }, 2700);
          return;
        }

        if (msg.type === 'caption:event') {
          setCaptions((prev) => {
            const filtered = prev.filter((c) => c.senderId !== msg.caption.senderId);
            return [...filtered.slice(-2), msg.caption];
          });
          if (msg.caption.isFinal) {
            window.setTimeout(() => {
              setCaptions((prev) => prev.filter((c) => c.id !== msg.caption.id));
            }, 4500);
          }
          return;
        }

        if (msg.type === 'webrtc:offer') {
          const peer = getOrCreatePeer(msg.fromId);
          const pc = peer.pc;
          const offerCollision = peer.makingOffer || pc.signalingState !== 'stable';
          peer.ignoreOffer = !peer.isPolite && offerCollision;
          if (peer.ignoreOffer) return;

          try {
            await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
            for (const c of peer.pendingCandidates) {
              await pc.addIceCandidate(new RTCIceCandidate(c));
            }
            peer.pendingCandidates = [];

            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            if (pc.localDescription) {
              sendWs({
                type: 'webrtc:answer',
                targetId: msg.fromId,
                sdp: pc.localDescription,
              });
            }
          } catch {
            // ignore signaling race
          }
          return;
        }

        if (msg.type === 'webrtc:answer') {
          const peer = peersRef.current.get(msg.fromId);
          if (!peer) return;
          try {
            await peer.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
            for (const c of peer.pendingCandidates) {
              await peer.pc.addIceCandidate(new RTCIceCandidate(c));
            }
            peer.pendingCandidates = [];
          } catch {
            // ignore
          }
          return;
        }

        if (msg.type === 'webrtc:ice-candidate') {
          const peer = getOrCreatePeer(msg.fromId);
          try {
            if (peer.pc.remoteDescription) {
              await peer.pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
            } else {
              peer.pendingCandidates.push(msg.candidate);
            }
          } catch {
            // ignore candidate errors
          }
          return;
        }

        if (msg.type === 'error') {
          setServerError(msg.message);
        }
      };

      ws.onclose = () => {
        if (isUnmountedRef.current) return;
        setConnectionState('reconnecting');
        reconnectTimerRef.current = window.setTimeout(connect, 1800);
      };

      ws.onerror = () => {
        // close handler triggers reconnect
      };
    };

    connect();

    const pingInterval = window.setInterval(() => {
      sendWs({ type: 'ping' });
    }, 25000);

    return () => {
      isUnmountedRef.current = true;
      window.clearInterval(pingInterval);
      if (reconnectTimerRef.current) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      for (const peerId of Array.from(peersRef.current.keys())) {
        closePeer(peerId);
      }
    };
  }, [closePeer, enabled, getOrCreatePeer, participantId, roomCode, sendWs]);

  // Live Captions via Browser SpeechRecognition (pt-BR)
  useEffect(() => {
    if (!enabled || !captionsEnabled || isMuted) return;

    const SpeechRecognitionCtor =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;

    if (!SpeechRecognitionCtor) {
      setCaptionsSupported(false);
      return;
    }

    setCaptionsSupported(true);
    let stopped = false;

    interface SpeechRec {
      lang: string;
      continuous: boolean;
      interimResults: boolean;
      onresult: ((ev: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
      onerror: ((ev: { error: string }) => void) | null;
      onend: (() => void) | null;
      start: () => void;
      stop: () => void;
    }

    const recognition = new SpeechRecognitionCtor() as SpeechRec;
    recognition.lang = 'pt-BR';
    recognition.continuous = true;
    recognition.interimResults = true;

    recognition.onresult = (event) => {
      const idx = event.resultIndex;
      const result = event.results[idx];
      if (!result || !result[0]) return;
      const transcript = result[0].transcript.trim();
      if (!transcript) return;
      sendWs({
        type: 'caption:send',
        text: transcript,
        isFinal: Boolean(result.isFinal),
      });
    };

    recognition.onerror = (ev) => {
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
        setCaptionsSupported(false);
        stopped = true;
      }
    };

    recognition.onend = () => {
      if (!stopped) {
        try {
          recognition.start();
        } catch {
          // ignore restart errors
        }
      }
    };

    try {
      recognition.start();
    } catch {
      setCaptionsSupported(false);
    }

    return () => {
      stopped = true;
      try {
        recognition.stop();
      } catch {
        // ignore
      }
    };
  }, [captionsEnabled, enabled, isMuted, sendWs]);

  const sendChatMessage = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const id = `${participantId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      sendWs({
        type: 'chat:send',
        id,
        text: trimmed,
      });
    },
    [participantId, sendWs],
  );

  const sendReaction = useCallback(
    (emoji: string) => {
      sendWs({
        type: 'reaction:send',
        emoji,
      });
    },
    [sendWs],
  );

  return {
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
    sendChatMessage,
    sendReaction,
  };
}
