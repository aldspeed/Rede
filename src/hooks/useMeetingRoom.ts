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
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
  iceCandidatePoolSize: 4,
};

interface PeerState {
  pc: RTCPeerConnection;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isPolite: boolean;
  initialOfferSent: boolean;
  remoteJoinedAt: number;
  pendingCandidates: RTCIceCandidateInit[];
  disconnectTimer: number | null;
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

function serializeSdp(sdp: RTCSessionDescriptionInit | RTCSessionDescription): RTCSessionDescriptionInit {
  return {
    type: sdp.type,
    sdp: sdp.sdp,
  };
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
  const pendingHttpEventsRef = useRef<ClientWsMessage[]>([]);
  const reconnectTimerRef = useRef<number | null>(null);
  const isUnmountedRef = useRef(false);
  const seenEventIdsRef = useRef<Set<string>>(new Set());

  localStreamRef.current = localStream;
  screenStreamRef.current = screenStream;
  mediaFlagsRef.current = { isMuted, isCameraOff, handRaised };
  identityRef.current = { displayName, avatarColor };

  const markEventSeen = useCallback((key: string): boolean => {
    if (seenEventIdsRef.current.has(key)) return false;
    seenEventIdsRef.current.add(key);
    if (seenEventIdsRef.current.size > 400) {
      const oldest = seenEventIdsRef.current.values().next().value;
      if (oldest) seenEventIdsRef.current.delete(oldest);
    }
    return true;
  }, []);

  const sendSignal = useCallback((msg: ClientWsMessage) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(msg));
      return;
    }
    if (msg.type !== 'ping' && msg.type !== 'join') {
      pendingHttpEventsRef.current.push(msg);
      if (pendingHttpEventsRef.current.length > 120) {
        pendingHttpEventsRef.current = pendingHttpEventsRef.current.slice(-120);
      }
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

    if (activeAudioTrack && localStreamRef.current) {
      if (audioSender) {
        void audioSender.replaceTrack(activeAudioTrack);
      } else {
        pc.addTrack(activeAudioTrack, localStreamRef.current);
      }
    } else if (!audioSender && pc.getTransceivers().every((t) => t.receiver.track.kind !== 'audio')) {
      pc.addTransceiver('audio', { direction: 'recvonly' });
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
    } else if (!videoSender && pc.getTransceivers().every((t) => t.receiver.track.kind !== 'video')) {
      pc.addTransceiver('video', { direction: 'recvonly' });
    }
  }, []);

  const closePeer = useCallback((remoteId: string) => {
    const peer = peersRef.current.get(remoteId);
    if (peer) {
      if (peer.disconnectTimer) {
        window.clearTimeout(peer.disconnectTimer);
      }
      try {
        peer.pc.onicecandidate = null;
        peer.pc.ontrack = null;
        peer.pc.onnegotiationneeded = null;
        peer.pc.onconnectionstatechange = null;
        peer.pc.oniceconnectionstatechange = null;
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
    (remoteId: string, remoteJoinedAt = 0): PeerState => {
      const existing = peersRef.current.get(remoteId);
      if (existing) {
        if (remoteJoinedAt && existing.remoteJoinedAt && existing.remoteJoinedAt !== remoteJoinedAt) {
          closePeer(remoteId);
        } else {
          if (remoteJoinedAt && !existing.remoteJoinedAt) {
            existing.remoteJoinedAt = remoteJoinedAt;
          }
          return existing;
        }
      }

      const pc = new RTCPeerConnection(ICE_SERVERS);
      const isPolite = participantId < remoteId;
      const peerState: PeerState = {
        pc,
        makingOffer: false,
        ignoreOffer: false,
        isPolite,
        initialOfferSent: false,
        remoteJoinedAt,
        pendingCandidates: [],
        disconnectTimer: null,
      };
      peersRef.current.set(remoteId, peerState);

      attachLocalTracksToPeer(pc);

      pc.ontrack = (event) => {
        const incomingTrack = event.track;
        setRemoteStreams((prev) => {
          const prevStream = prev[remoteId];
          if (prevStream) {
            const kept = prevStream.getTracks().filter((t) => t.kind !== incomingTrack.kind);
            const updated = new MediaStream([...kept, incomingTrack]);
            return { ...prev, [remoteId]: updated };
          }
          return { ...prev, [remoteId]: event.streams[0] || new MediaStream([incomingTrack]) };
        });
      };

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          sendSignal({
            type: 'webrtc:ice-candidate',
            targetId: remoteId,
            candidate: event.candidate.toJSON(),
          });
        }
      };

      pc.onnegotiationneeded = async () => {
        if (peerState.makingOffer || pc.signalingState !== 'stable') return;
        try {
          peerState.makingOffer = true;
          peerState.initialOfferSent = true;
          const offer = await pc.createOffer({
            offerToReceiveAudio: true,
            offerToReceiveVideo: true,
          });
          await pc.setLocalDescription(offer);
          if (pc.localDescription) {
            sendSignal({
              type: 'webrtc:offer',
              targetId: remoteId,
              sdp: serializeSdp(pc.localDescription),
            });
          }
        } catch {
          // ignore negotiation race
        } finally {
          peerState.makingOffer = false;
        }
      };

      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
          if (peerState.disconnectTimer) {
            window.clearTimeout(peerState.disconnectTimer);
            peerState.disconnectTimer = null;
          }
        } else if (pc.iceConnectionState === 'disconnected') {
          if (!peerState.disconnectTimer) {
            peerState.disconnectTimer = window.setTimeout(() => {
              peerState.disconnectTimer = null;
              if (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed') {
                pc.restartIce();
              }
            }, 3000);
          }
        } else if (pc.iceConnectionState === 'failed') {
          pc.restartIce();
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed') {
          pc.restartIce();
        }
      };

      return peerState;
    },
    [attachLocalTracksToPeer, closePeer, participantId, sendSignal],
  );

  // Sync localStream / screenStream updates across existing peers
  useEffect(() => {
    if (!enabled) return;
    for (const [, peer] of peersRef.current.entries()) {
      const pc = peer.pc;
      const activeVideoTrack =
        screenStream?.getVideoTracks()[0] || localStream?.getVideoTracks()[0] || null;
      const activeAudioTrack = localStream?.getAudioTracks()[0] || null;

      const transceivers = pc.getTransceivers();
      const audioTransceiver = transceivers.find((t) => t.receiver.track.kind === 'audio');
      const videoTransceiver = transceivers.find((t) => t.receiver.track.kind === 'video');

      if (activeAudioTrack && localStream) {
        if (audioTransceiver) {
          audioTransceiver.direction = 'sendrecv';
          void audioTransceiver.sender.replaceTrack(activeAudioTrack);
        } else {
          pc.addTrack(activeAudioTrack, localStream);
        }
      }

      if (activeVideoTrack) {
        const ownerStream = screenStream?.getVideoTracks()[0] ? screenStream : localStream!;
        if (videoTransceiver) {
          videoTransceiver.direction = 'sendrecv';
          void videoTransceiver.sender.replaceTrack(activeVideoTrack);
        } else if (ownerStream) {
          pc.addTrack(activeVideoTrack, ownerStream);
        }
      }
    }
  }, [enabled, localStream, screenStream]);

  // Sync media flags (mute, camera off, screen sharing, hand raised) to server
  useEffect(() => {
    if (!enabled) return;
    sendSignal({
      type: 'media:update',
      isMuted,
      isCameraOff,
      isScreenSharing: Boolean(screenStream),
      handRaised,
    });
  }, [enabled, handRaised, isCameraOff, isMuted, screenStream, sendSignal]);

  // Handle incoming server messages (shared between WebSocket and HTTP sync fallback)
  const handleServerEventRef = useRef<(msg: ServerWsMessage) => Promise<void>>(async () => {});
  handleServerEventRef.current = async (msg: ServerWsMessage) => {
    if (msg.type === 'room:state') {
      setParticipants(msg.participants);
      setMessages((prev) => {
        if (msg.messages.length === 0) return prev;
        const byId = new Map(prev.map((m) => [m.id, m]));
        let changed = false;
        for (const m of msg.messages) {
          if (!byId.has(m.id)) {
            byId.set(m.id, m);
            changed = true;
          }
        }
        return changed
          ? Array.from(byId.values()).sort((a, b) => a.timestamp - b.timestamp)
          : prev;
      });

      const activeIds = new Set(msg.participants.map((p) => p.id));
      for (const existingPeerId of Array.from(peersRef.current.keys())) {
        if (!activeIds.has(existingPeerId)) {
          closePeer(existingPeerId);
        }
      }

      for (const p of msg.participants) {
        if (p.id === participantId) continue;
        const peer = getOrCreatePeer(p.id, p.joinedAt);
        if (
          participantId > p.id &&
          !peer.initialOfferSent &&
          !peer.pc.remoteDescription &&
          peer.pc.signalingState === 'stable' &&
          !peer.makingOffer
        ) {
          try {
            peer.makingOffer = true;
            peer.initialOfferSent = true;
            const offer = await peer.pc.createOffer({
              offerToReceiveAudio: true,
              offerToReceiveVideo: true,
            });
            await peer.pc.setLocalDescription(offer);
            if (peer.pc.localDescription) {
              sendSignal({
                type: 'webrtc:offer',
                targetId: p.id,
                sdp: serializeSdp(peer.pc.localDescription),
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
        const peer = getOrCreatePeer(msg.participant.id, msg.participant.joinedAt);
        if (
          participantId > msg.participant.id &&
          !peer.initialOfferSent &&
          !peer.pc.remoteDescription &&
          peer.pc.signalingState === 'stable' &&
          !peer.makingOffer
        ) {
          try {
            peer.makingOffer = true;
            peer.initialOfferSent = true;
            const offer = await peer.pc.createOffer({
              offerToReceiveAudio: true,
              offerToReceiveVideo: true,
            });
            await peer.pc.setLocalDescription(offer);
            if (peer.pc.localDescription) {
              sendSignal({
                type: 'webrtc:offer',
                targetId: msg.participant.id,
                sdp: serializeSdp(peer.pc.localDescription),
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
      if (!markEventSeen(`reaction:${msg.reaction.id}`)) return;
      setReactions((prev) => [...prev.slice(-14), msg.reaction]);
      window.setTimeout(() => {
        setReactions((prev) => prev.filter((r) => r.id !== msg.reaction.id));
      }, 2700);
      return;
    }

    if (msg.type === 'caption:event') {
      if (!markEventSeen(`caption:${msg.caption.id}`)) return;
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
        peer.initialOfferSent = true;
        await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        for (const c of peer.pendingCandidates) {
          await pc.addIceCandidate(new RTCIceCandidate(c));
        }
        peer.pendingCandidates = [];

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        if (pc.localDescription) {
          sendSignal({
            type: 'webrtc:answer',
            targetId: msg.fromId,
            sdp: serializeSdp(pc.localDescription),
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

  // Dual-transport connection: WebSocket primary + automatic HTTP Sync fallback
  useEffect(() => {
    if (!enabled || !roomCode) return;
    isUnmountedRef.current = false;

    const runHttpSync = async () => {
      if (isUnmountedRef.current) return;
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) return;

      const outgoing = pendingHttpEventsRef.current.splice(0, pendingHttpEventsRef.current.length);
      try {
        const res = await fetch(`/api/rooms/${encodeURIComponent(roomCode)}/sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            participant: {
              id: participantId,
              name: identityRef.current.displayName || 'Convidado',
              isMuted: mediaFlagsRef.current.isMuted,
              isCameraOff: mediaFlagsRef.current.isCameraOff,
              isScreenSharing: Boolean(screenStreamRef.current),
              handRaised: mediaFlagsRef.current.handRaised,
              avatarColor: identityRef.current.avatarColor,
            },
            events: outgoing,
          }),
        });
        if (!res.ok) {
          if (outgoing.length > 0) {
            pendingHttpEventsRef.current.unshift(...outgoing);
          }
          setConnectionState('reconnecting');
          return;
        }
        const data = (await res.json()) as {
          roomCode: string;
          participants: Participant[];
          messages: ChatMessage[];
          events: ServerWsMessage[];
        };
        setConnectionState('connected');
        setServerError(null);

        await handleServerEventRef.current({
          type: 'room:state',
          roomCode: data.roomCode,
          participants: data.participants,
          messages: data.messages,
        });

        for (const evt of data.events) {
          await handleServerEventRef.current(evt);
        }
      } catch {
        if (outgoing.length > 0) {
          pendingHttpEventsRef.current.unshift(...outgoing);
        }
        setConnectionState('reconnecting');
      }
    };

    const connectWs = () => {
      if (isUnmountedRef.current) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws`;
      let ws: WebSocket;
      try {
        ws = new WebSocket(wsUrl);
      } catch {
        void runHttpSync();
        return;
      }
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
        const queued = pendingHttpEventsRef.current.splice(0, pendingHttpEventsRef.current.length);
        for (const evt of queued) {
          ws.send(JSON.stringify(evt));
        }
      };

      ws.onmessage = async (event) => {
        let msg: ServerWsMessage;
        try {
          msg = JSON.parse(event.data as string) as ServerWsMessage;
        } catch {
          return;
        }
        await handleServerEventRef.current(msg);
      };

      ws.onclose = () => {
        if (isUnmountedRef.current) return;
        wsRef.current = null;
        void runHttpSync();
        reconnectTimerRef.current = window.setTimeout(connectWs, 3500);
      };

      ws.onerror = () => {
        // close handler or HTTP sync takes over
      };
    };

    connectWs();

    const initialHttpTimer = window.setTimeout(() => {
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        void runHttpSync();
      }
    }, 600);

    const httpPollInterval = window.setInterval(() => {
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        void runHttpSync();
      }
    }, 1000);

    const pingInterval = window.setInterval(() => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'ping' } satisfies ClientWsMessage));
      }
    }, 20000);

    const handleBeforeUnload = () => {
      if (navigator.sendBeacon) {
        const blob = new Blob([JSON.stringify({ participantId })], {
          type: 'application/json',
        });
        navigator.sendBeacon(`/api/rooms/${encodeURIComponent(roomCode)}/leave`, blob);
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      isUnmountedRef.current = true;
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.clearTimeout(initialHttpTimer);
      window.clearInterval(httpPollInterval);
      window.clearInterval(pingInterval);
      if (reconnectTimerRef.current) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      void fetch(`/api/rooms/${encodeURIComponent(roomCode)}/leave`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ participantId }),
        keepalive: true,
      }).catch(() => {});
      for (const peerId of Array.from(peersRef.current.keys())) {
        closePeer(peerId);
      }
    };
  }, [closePeer, enabled, getOrCreatePeer, participantId, roomCode]);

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
      const id = `${participantId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      sendSignal({
        type: 'caption:send',
        id,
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
  }, [captionsEnabled, enabled, isMuted, participantId, sendSignal]);

  const sendChatMessage = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const id = `${participantId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      sendSignal({
        type: 'chat:send',
        id,
        text: trimmed,
      });
    },
    [participantId, sendSignal],
  );

  const sendReaction = useCallback(
    (emoji: string) => {
      const id = `${participantId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      sendSignal({
        type: 'reaction:send',
        id,
        emoji,
      });
    },
    [participantId, sendSignal],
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
