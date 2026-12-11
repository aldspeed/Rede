import { useCallback, useEffect, useRef, useState } from 'react';
import Peer, { type DataConnection } from 'peerjs';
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
};

interface PeerState {
  pc: RTCPeerConnection;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isPolite: boolean;
  initialOfferSent: boolean;
  pendingCandidates: RTCIceCandidateInit[];
}

type RtcSignalPayload =
  | { type: 'webrtc:offer'; sdp: RTCSessionDescriptionInit }
  | { type: 'webrtc:answer'; sdp: RTCSessionDescriptionInit }
  | { type: 'webrtc:ice-candidate'; candidate: RTCIceCandidateInit };

type PeerPacket =
  | {
      kind: 'hello';
      participant: Participant;
    }
  | {
      kind: 'state';
      participants: Participant[];
      messages: ChatMessage[];
    }
  | {
      kind: 'participant:upsert';
      participant: Participant;
    }
  | {
      kind: 'participant:leave';
      participantId: string;
    }
  | {
      kind: 'chat';
      message: ChatMessage;
    }
  | {
      kind: 'reaction';
      reaction: ReactionEvent;
    }
  | {
      kind: 'caption';
      caption: CaptionEvent;
    }
  | {
      kind: 'rtc:signal';
      fromId: string;
      targetId: string;
      signal: RtcSignalPayload;
    };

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
  const joinedAtRef = useRef<number>(Date.now());
  const pendingHttpEventsRef = useRef<ClientWsMessage[]>([]);
  const reconnectTimerRef = useRef<number | null>(null);
  const isUnmountedRef = useRef(false);

  // Unified multi-transport participant & message tracking
  const serverParticipantsRef = useRef<Map<string, Participant>>(new Map());
  const peerParticipantsRef = useRef<Map<string, Participant>>(new Map());
  const messagesRef = useRef<ChatMessage[]>([]);
  const seenEventIdsRef = useRef<Set<string>>(new Set());

  // PeerJS bridge refs (cross-instance / cross-URL room sync without external DB)
  const peerBridgeSendRef = useRef<(msg: ClientWsMessage) => void>(() => {});
  const wsConnectedRef = useRef(false);
  const peerBridgeReadyRef = useRef(false);

  localStreamRef.current = localStream;
  screenStreamRef.current = screenStream;
  mediaFlagsRef.current = { isMuted, isCameraOff, handRaised };
  identityRef.current = { displayName, avatarColor };

  const buildSelfParticipant = useCallback((): Participant => {
    return {
      id: participantId,
      name: identityRef.current.displayName || 'Convidado',
      isMuted: mediaFlagsRef.current.isMuted,
      isCameraOff: mediaFlagsRef.current.isCameraOff,
      isScreenSharing: Boolean(screenStreamRef.current),
      handRaised: mediaFlagsRef.current.handRaised,
      joinedAt: joinedAtRef.current,
      avatarColor: identityRef.current.avatarColor,
    };
  }, [participantId]);

  const markEventSeen = useCallback((id: string): boolean => {
    if (!id) return true;
    if (seenEventIdsRef.current.has(id)) return false;
    seenEventIdsRef.current.add(id);
    if (seenEventIdsRef.current.size > 400) {
      const oldest = seenEventIdsRef.current.values().next().value;
      if (oldest) seenEventIdsRef.current.delete(oldest);
    }
    return true;
  }, []);

  const sendSignal = useCallback((msg: ClientWsMessage) => {
    // 1. Forward over PeerJS cross-instance bridge
    peerBridgeSendRef.current(msg);

    // 2. Forward over WebSocket or queue for HTTP sync fallback
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(msg));
      return;
    }
    if (msg.type !== 'ping' && msg.type !== 'join') {
      pendingHttpEventsRef.current.push(msg);
      if (pendingHttpEventsRef.current.length > 100) {
        pendingHttpEventsRef.current = pendingHttpEventsRef.current.slice(-100);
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
        initialOfferSent: false,
        pendingCandidates: [],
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

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed') {
          pc.restartIce();
        }
      };

      return peerState;
    },
    [attachLocalTracksToPeer, participantId, sendSignal],
  );

  const reconcileParticipantsRef = useRef<() => Promise<void>>(async () => {});
  reconcileParticipantsRef.current = async () => {
    const mergedMap = new Map<string, Participant>();
    for (const p of serverParticipantsRef.current.values()) {
      mergedMap.set(p.id, p);
    }
    for (const p of peerParticipantsRef.current.values()) {
      const existing = mergedMap.get(p.id);
      mergedMap.set(p.id, existing ? { ...existing, ...p } : p);
    }
    // Self state is always authoritative locally
    mergedMap.set(participantId, buildSelfParticipant());

    const mergedList = Array.from(mergedMap.values()).sort(
      (a, b) => a.joinedAt - b.joinedAt || a.id.localeCompare(b.id),
    );
    setParticipants(mergedList);

    // Close WebRTC peers that are no longer present in either transport
    for (const existingPeerId of Array.from(peersRef.current.keys())) {
      if (!mergedMap.has(existingPeerId)) {
        closePeer(existingPeerId);
      }
    }

    // Ensure WebRTC connections exist for all remote participants
    for (const p of mergedList) {
      if (p.id === participantId) continue;
      const peer = getOrCreatePeer(p.id);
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
  };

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

  // Sync media flags (mute, camera off, screen sharing, hand raised) across transports
  useEffect(() => {
    if (!enabled) return;
    sendSignal({
      type: 'media:update',
      isMuted,
      isCameraOff,
      isScreenSharing: Boolean(screenStream),
      handRaised,
    });
    void reconcileParticipantsRef.current();
  }, [enabled, handRaised, isCameraOff, isMuted, screenStream, sendSignal]);

  // Handle incoming server or PeerJS events uniformly
  const handleServerEventRef = useRef<(msg: ServerWsMessage) => Promise<void>>(async () => {});
  handleServerEventRef.current = async (msg: ServerWsMessage) => {
    if (msg.type === 'room:state') {
      const nextServerMap = new Map<string, Participant>();
      for (const p of msg.participants) {
        nextServerMap.set(p.id, p);
      }
      serverParticipantsRef.current = nextServerMap;

      if (msg.messages.length > 0) {
        setMessages((prev) => {
          const byId = new Map(prev.map((m) => [m.id, m]));
          let changed = false;
          for (const m of msg.messages) {
            if (!byId.has(m.id)) {
              byId.set(m.id, m);
              changed = true;
            }
          }
          if (!changed) return prev;
          const merged = Array.from(byId.values()).sort((a, b) => a.timestamp - b.timestamp);
          messagesRef.current = merged;
          return merged;
        });
      }

      await reconcileParticipantsRef.current();
      return;
    }

    if (msg.type === 'participant:joined' || msg.type === 'participant:updated') {
      serverParticipantsRef.current.set(msg.participant.id, msg.participant);
      await reconcileParticipantsRef.current();
      return;
    }

    if (msg.type === 'participant:left') {
      serverParticipantsRef.current.delete(msg.participantId);
      peerParticipantsRef.current.delete(msg.participantId);
      await reconcileParticipantsRef.current();
      return;
    }

    if (msg.type === 'chat:message') {
      setMessages((prev) => {
        if (prev.some((m) => m.id === msg.message.id)) return prev;
        const next = [...prev, msg.message].sort((a, b) => a.timestamp - b.timestamp);
        messagesRef.current = next;
        return next;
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

  // Multi-transport signaling: WebSocket + HTTP Sync + PeerJS Cross-Instance Room Coordinator
  useEffect(() => {
    if (!enabled || !roomCode) return;
    isUnmountedRef.current = false;
    joinedAtRef.current = Date.now();
    serverParticipantsRef.current = new Map();
    peerParticipantsRef.current = new Map();
    peerParticipantsRef.current.set(participantId, buildSelfParticipant());
    void reconcileParticipantsRef.current();

    // --- 1. PeerJS Cross-Instance Room Mesh ---
    const cleanCode = roomCode.toLowerCase().replace(/[^a-z0-9]/g, '');
    const coordinatorPeerId = `rda-discipulos-v1-${cleanCode}`;
    let activePeer: Peer | null = null;
    let isCoordinator = false;
    let coordinatorConn: DataConnection | null = null;
    const clientConns = new Map<string, { conn: DataConnection; participantId?: string }>();
    let pendingPeerPackets: PeerPacket[] = [];
    let bridgeRetryTimer: number | null = null;
    let failoverGraceTimer: number | null = null;

    const broadcastFromCoordinator = (pkt: PeerPacket, excludeConnPeerId?: string) => {
      for (const [remotePeerId, entry] of clientConns.entries()) {
        if (excludeConnPeerId && remotePeerId === excludeConnPeerId) continue;
        if (entry.conn.open) {
          try {
            entry.conn.send(pkt);
          } catch {
            // ignore send failure on closing socket
          }
        }
      }
    };

    const sendPacketOverPeerBridge = (pkt: PeerPacket) => {
      if (isCoordinator) {
        if (pkt.kind === 'rtc:signal') {
          for (const entry of clientConns.values()) {
            if (entry.participantId === pkt.targetId && entry.conn.open) {
              try {
                entry.conn.send(pkt);
              } catch {
                // ignore
              }
              return;
            }
          }
          return;
        }
        broadcastFromCoordinator(pkt);
        return;
      }

      if (coordinatorConn && coordinatorConn.open) {
        try {
          coordinatorConn.send(pkt);
        } catch {
          pendingPeerPackets.push(pkt);
        }
      } else if (pkt.kind === 'rtc:signal' || pkt.kind === 'chat' || pkt.kind === 'participant:upsert') {
        pendingPeerPackets.push(pkt);
        if (pendingPeerPackets.length > 60) {
          pendingPeerPackets = pendingPeerPackets.slice(-60);
        }
      }
    };

    peerBridgeSendRef.current = (msg: ClientWsMessage) => {
      if (msg.type === 'ping' || msg.type === 'join') return;

      if (msg.type === 'media:update') {
        const self = buildSelfParticipant();
        peerParticipantsRef.current.set(participantId, self);
        sendPacketOverPeerBridge({ kind: 'participant:upsert', participant: self });
        return;
      }

      if (msg.type === 'chat:send') {
        const chatMsg: ChatMessage = {
          id: msg.id,
          senderId: participantId,
          senderName: identityRef.current.displayName || 'Convidado',
          text: msg.text,
          timestamp: Date.now(),
        };
        sendPacketOverPeerBridge({ kind: 'chat', message: chatMsg });
        return;
      }

      if (msg.type === 'reaction:send') {
        const reactionEvt: ReactionEvent = {
          id: msg.id || `${participantId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          senderId: participantId,
          senderName: identityRef.current.displayName || 'Convidado',
          emoji: msg.emoji,
          timestamp: Date.now(),
        };
        sendPacketOverPeerBridge({ kind: 'reaction', reaction: reactionEvt });
        return;
      }

      if (msg.type === 'caption:send') {
        const captionEvt: CaptionEvent = {
          id: msg.id || `${participantId}-${Date.now()}`,
          senderId: participantId,
          senderName: identityRef.current.displayName || 'Convidado',
          text: msg.text,
          isFinal: msg.isFinal,
          timestamp: Date.now(),
        };
        sendPacketOverPeerBridge({ kind: 'caption', caption: captionEvt });
        return;
      }

      if (msg.type === 'webrtc:offer') {
        sendPacketOverPeerBridge({
          kind: 'rtc:signal',
          fromId: participantId,
          targetId: msg.targetId,
          signal: { type: 'webrtc:offer', sdp: serializeSdp(msg.sdp) },
        });
        return;
      }

      if (msg.type === 'webrtc:answer') {
        sendPacketOverPeerBridge({
          kind: 'rtc:signal',
          fromId: participantId,
          targetId: msg.targetId,
          signal: { type: 'webrtc:answer', sdp: serializeSdp(msg.sdp) },
        });
        return;
      }

      if (msg.type === 'webrtc:ice-candidate') {
        sendPacketOverPeerBridge({
          kind: 'rtc:signal',
          fromId: participantId,
          targetId: msg.targetId,
          signal: { type: 'webrtc:ice-candidate', candidate: msg.candidate },
        });
      }
    };

    const getMergedSnapshotForPeer = (): Participant[] => {
      const map = new Map<string, Participant>();
      for (const p of serverParticipantsRef.current.values()) map.set(p.id, p);
      for (const p of peerParticipantsRef.current.values()) map.set(p.id, p);
      map.set(participantId, buildSelfParticipant());
      return Array.from(map.values()).sort((a, b) => a.joinedAt - b.joinedAt || a.id.localeCompare(b.id));
    };

    const handleIncomingPeerPacket = async (pkt: PeerPacket, sourceConnPeerId?: string) => {
      if (isUnmountedRef.current) return;

      if (pkt.kind === 'hello') {
        if (isCoordinator && sourceConnPeerId) {
          const entry = clientConns.get(sourceConnPeerId);
          if (entry) {
            entry.participantId = pkt.participant.id;
          }
          peerParticipantsRef.current.set(pkt.participant.id, pkt.participant);

          // Send full snapshot back to the newly connected peer
          if (entry?.conn.open) {
            try {
              entry.conn.send({
                kind: 'state',
                participants: getMergedSnapshotForPeer(),
                messages: messagesRef.current,
              } satisfies PeerPacket);
            } catch {
              // ignore
            }
          }

          // Notify all other connected PeerJS clients
          broadcastFromCoordinator(
            { kind: 'participant:upsert', participant: pkt.participant },
            sourceConnPeerId,
          );
          await reconcileParticipantsRef.current();
        }
        return;
      }

      if (pkt.kind === 'state') {
        if (failoverGraceTimer) {
          window.clearTimeout(failoverGraceTimer);
          failoverGraceTimer = null;
        }
        const nextPeerMap = new Map<string, Participant>();
        for (const p of pkt.participants) {
          nextPeerMap.set(p.id, p);
        }
        nextPeerMap.set(participantId, buildSelfParticipant());
        peerParticipantsRef.current = nextPeerMap;

        if (pkt.messages.length > 0) {
          setMessages((prev) => {
            const byId = new Map(prev.map((m) => [m.id, m]));
            let changed = false;
            for (const m of pkt.messages) {
              if (!byId.has(m.id)) {
                byId.set(m.id, m);
                changed = true;
              }
            }
            if (!changed) return prev;
            const merged = Array.from(byId.values()).sort((a, b) => a.timestamp - b.timestamp);
            messagesRef.current = merged;
            return merged;
          });
        }

        await reconcileParticipantsRef.current();
        return;
      }

      if (pkt.kind === 'participant:upsert') {
        peerParticipantsRef.current.set(pkt.participant.id, pkt.participant);
        if (isCoordinator && sourceConnPeerId) {
          broadcastFromCoordinator(pkt, sourceConnPeerId);
        }
        await reconcileParticipantsRef.current();
        return;
      }

      if (pkt.kind === 'participant:leave') {
        peerParticipantsRef.current.delete(pkt.participantId);
        serverParticipantsRef.current.delete(pkt.participantId);
        if (isCoordinator && sourceConnPeerId) {
          broadcastFromCoordinator(pkt, sourceConnPeerId);
        }
        await reconcileParticipantsRef.current();
        return;
      }

      if (pkt.kind === 'chat') {
        if (isCoordinator && sourceConnPeerId) {
          broadcastFromCoordinator(pkt, sourceConnPeerId);
        }
        await handleServerEventRef.current({
          type: 'chat:message',
          message: pkt.message,
        });
        return;
      }

      if (pkt.kind === 'reaction') {
        if (isCoordinator && sourceConnPeerId) {
          broadcastFromCoordinator(pkt, sourceConnPeerId);
        }
        await handleServerEventRef.current({
          type: 'reaction:event',
          reaction: pkt.reaction,
        });
        return;
      }

      if (pkt.kind === 'caption') {
        if (isCoordinator && sourceConnPeerId) {
          broadcastFromCoordinator(pkt, sourceConnPeerId);
        }
        await handleServerEventRef.current({
          type: 'caption:event',
          caption: pkt.caption,
        });
        return;
      }

      if (pkt.kind === 'rtc:signal') {
        if (pkt.targetId === participantId) {
          if (pkt.signal.type === 'webrtc:offer') {
            await handleServerEventRef.current({
              type: 'webrtc:offer',
              fromId: pkt.fromId,
              sdp: pkt.signal.sdp,
            });
          } else if (pkt.signal.type === 'webrtc:answer') {
            await handleServerEventRef.current({
              type: 'webrtc:answer',
              fromId: pkt.fromId,
              sdp: pkt.signal.sdp,
            });
          } else {
            await handleServerEventRef.current({
              type: 'webrtc:ice-candidate',
              fromId: pkt.fromId,
              candidate: pkt.signal.candidate,
            });
          }
          return;
        }

        // Coordinator relays targeted WebRTC signaling between clients
        if (isCoordinator) {
          for (const entry of clientConns.values()) {
            if (entry.participantId === pkt.targetId && entry.conn.open) {
              try {
                entry.conn.send(pkt);
              } catch {
                // ignore
              }
              return;
            }
          }
        }
      }
    };

    const cleanupPeerBridge = () => {
      if (bridgeRetryTimer) {
        window.clearTimeout(bridgeRetryTimer);
        bridgeRetryTimer = null;
      }
      if (failoverGraceTimer) {
        window.clearTimeout(failoverGraceTimer);
        failoverGraceTimer = null;
      }
      if (coordinatorConn) {
        try {
          coordinatorConn.close();
        } catch {
          // ignore
        }
        coordinatorConn = null;
      }
      for (const entry of clientConns.values()) {
        try {
          entry.conn.close();
        } catch {
          // ignore
        }
      }
      clientConns.clear();
      if (activePeer) {
        try {
          activePeer.destroy();
        } catch {
          // ignore
        }
        activePeer = null;
      }
      isCoordinator = false;
      peerBridgeReadyRef.current = false;
    };

    const scheduleBridgeRestart = (delayMs: number) => {
      if (isUnmountedRef.current || bridgeRetryTimer) return;
      bridgeRetryTimer = window.setTimeout(() => {
        bridgeRetryTimer = null;
        if (!isUnmountedRef.current) {
          startPeerBridge();
        }
      }, delayMs);
    };

    const connectAsClientPeer = () => {
      if (isUnmountedRef.current) return;
      cleanupPeerBridge();

      let clientPeer: Peer;
      try {
        clientPeer = new Peer({ debug: 0, config: ICE_SERVERS });
      } catch {
        scheduleBridgeRestart(2000);
        return;
      }
      activePeer = clientPeer;
      isCoordinator = false;

      clientPeer.on('open', () => {
        if (isUnmountedRef.current || activePeer !== clientPeer) return;
        const conn = clientPeer.connect(coordinatorPeerId, { reliable: true });
        coordinatorConn = conn;

        conn.on('open', () => {
          if (isUnmountedRef.current || coordinatorConn !== conn) return;
          peerBridgeReadyRef.current = true;
          setConnectionState('connected');
          setServerError(null);

          conn.send({
            kind: 'hello',
            participant: buildSelfParticipant(),
          } satisfies PeerPacket);

          const queued = pendingPeerPackets.splice(0, pendingPeerPackets.length);
          for (const pkt of queued) {
            try {
              conn.send(pkt);
            } catch {
              // ignore
            }
          }
        });

        conn.on('data', (raw) => {
          void handleIncomingPeerPacket(raw as PeerPacket);
        });

        conn.on('close', () => {
          if (isUnmountedRef.current) return;
          peerBridgeReadyRef.current = false;
          coordinatorConn = null;
          // Coordinator left or dropped: attempt leader election after short jitter
          scheduleBridgeRestart(350 + Math.floor(Math.random() * 650));
        });

        conn.on('error', () => {
          if (isUnmountedRef.current) return;
          peerBridgeReadyRef.current = false;
        });
      });

      clientPeer.on('disconnected', () => {
        if (!isUnmountedRef.current && !clientPeer.destroyed) {
          try {
            clientPeer.reconnect();
          } catch {
            // ignore
          }
        }
      });

      clientPeer.on('error', (err) => {
        if (isUnmountedRef.current) return;
        const errType = (err as { type?: string })?.type;
        if (errType === 'peer-unavailable') {
          // Coordinator vanished right as we connected; re-elect coordinator
          scheduleBridgeRestart(300 + Math.floor(Math.random() * 500));
        } else if (errType === 'network' || errType === 'server-error' || errType === 'socket-error') {
          scheduleBridgeRestart(2500);
        }
      });
    };

    const startPeerBridge = () => {
      if (isUnmountedRef.current) return;
      cleanupPeerBridge();

      let coordPeer: Peer;
      try {
        coordPeer = new Peer(coordinatorPeerId, { debug: 0, config: ICE_SERVERS });
      } catch {
        scheduleBridgeRestart(2000);
        return;
      }
      activePeer = coordPeer;

      coordPeer.on('open', () => {
        if (isUnmountedRef.current || activePeer !== coordPeer) return;
        isCoordinator = true;
        peerBridgeReadyRef.current = true;
        setConnectionState('connected');
        setServerError(null);
        peerParticipantsRef.current.set(participantId, buildSelfParticipant());
        void reconcileParticipantsRef.current();
      });

      coordPeer.on('connection', (conn) => {
        if (isUnmountedRef.current) {
          conn.close();
          return;
        }
        const entry = { conn, participantId: undefined as string | undefined };
        clientConns.set(conn.peer, entry);

        conn.on('data', (raw) => {
          void handleIncomingPeerPacket(raw as PeerPacket, conn.peer);
        });

        conn.on('close', () => {
          const closedEntry = clientConns.get(conn.peer);
          clientConns.delete(conn.peer);
          if (closedEntry?.participantId) {
            const leftId = closedEntry.participantId;
            // Only remove if no other open DataConnection belongs to this participantId
            const stillHasConn = Array.from(clientConns.values()).some(
              (c) => c.participantId === leftId && c.conn.open,
            );
            if (!stillHasConn) {
              peerParticipantsRef.current.delete(leftId);
              broadcastFromCoordinator({ kind: 'participant:leave', participantId: leftId });
              void reconcileParticipantsRef.current();
            }
          }
        });

        conn.on('error', () => {
          // handled by close
        });
      });

      coordPeer.on('disconnected', () => {
        if (!isUnmountedRef.current && !coordPeer.destroyed) {
          try {
            coordPeer.reconnect();
          } catch {
            // ignore
          }
        }
      });

      coordPeer.on('error', (err) => {
        if (isUnmountedRef.current) return;
        const errType = (err as { type?: string })?.type;
        if (errType === 'unavailable-id') {
          // Room coordinator already exists on another device/instance -> join as client
          connectAsClientPeer();
        } else if (errType === 'network' || errType === 'server-error' || errType === 'socket-error') {
          scheduleBridgeRestart(2500);
        }
      });
    };

    startPeerBridge();

    // --- 2. Server.ts WebSocket + HTTP Sync Transport ---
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
          if (!peerBridgeReadyRef.current) {
            setConnectionState('reconnecting');
          }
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
        if (!peerBridgeReadyRef.current) {
          setConnectionState('reconnecting');
        }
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
        wsConnectedRef.current = true;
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
        wsConnectedRef.current = false;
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
    }, 1100);

    const pingInterval = window.setInterval(() => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'ping' } satisfies ClientWsMessage));
      }
    }, 20000);

    const handleBeforeUnload = () => {
      sendPacketOverPeerBridge({ kind: 'participant:leave', participantId });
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
      sendPacketOverPeerBridge({ kind: 'participant:leave', participantId });
      cleanupPeerBridge();
      peerBridgeSendRef.current = () => {};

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
  }, [buildSelfParticipant, closePeer, enabled, getOrCreatePeer, participantId, roomCode]);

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
      const isFinal = Boolean(result.isFinal);
      sendSignal({
        type: 'caption:send',
        id,
        text: transcript,
        isFinal,
      });
      void handleServerEventRef.current({
        type: 'caption:event',
        caption: {
          id,
          senderId: participantId,
          senderName: identityRef.current.displayName || 'Convidado',
          text: transcript,
          isFinal,
          timestamp: Date.now(),
        },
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
      // Immediately render locally (deduped if server also echoes it back)
      void handleServerEventRef.current({
        type: 'chat:message',
        message: {
          id,
          senderId: participantId,
          senderName: identityRef.current.displayName || 'Convidado',
          text: trimmed,
          timestamp: Date.now(),
        },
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
      // Immediately trigger locally (deduped if server also echoes it back)
      void handleServerEventRef.current({
        type: 'reaction:event',
        reaction: {
          id,
          senderId: participantId,
          senderName: identityRef.current.displayName || 'Convidado',
          emoji,
          timestamp: Date.now(),
        },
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
