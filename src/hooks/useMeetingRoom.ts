import { useCallback, useEffect, useRef, useState } from 'react';
import mqtt, { type MqttClient } from 'mqtt';
import type {
  CaptionEvent,
  ChatMessage,
  ClientWsMessage,
  Participant,
  ReactionEvent,
  RoomAccessMode,
  RoomAccessState,
  ServerWsMessage,
} from '../types/meeting';
import {
  computeRoomPasswordVerifier,
  generateRandomHex,
  sha256Hex,
  timingSafeEqualHex,
} from '../utils/roomAuth';

const ICE_SERVERS: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
  iceCandidatePoolSize: 4,
};

const BROWSER_MQTT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
];

const MQTT_TOPIC_PREFIX = 'rda-discipulos/v1-6735871d/cli';
const MQTT_PEER_TTL_MS = 15000;

interface PeerState {
  pc: RTCPeerConnection;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isPolite: boolean;
  initialOfferSent: boolean;
  needsRenegotiation: boolean;
  remoteJoinedAt: number;
  pendingCandidates: RTCIceCandidateInit[];
  disconnectTimer: number | null;
}

type BrowserBusPacket =
  | {
      kind: 'hello';
      senderId: string;
      participant: Participant;
      roomAccess?: RoomAccessState;
    }
  | {
      kind: 'lobby:peek';
      senderId: string;
    }
  | {
      kind: 'presence:reply';
      senderId: string;
      targetId?: string;
      participant: Participant;
      messages: ChatMessage[];
      roomAccess?: RoomAccessState;
    }
  | {
      kind: 'heartbeat';
      senderId: string;
      participant: Participant;
      roomAccess?: RoomAccessState;
    }
  | {
      kind: 'room:access';
      senderId: string;
      roomAccess: RoomAccessState;
    }
  | {
      kind: 'host:mute';
      senderId: string;
      targetId?: string;
      byName: string;
      reason: 'single' | 'all' | 'locked';
      roomAccess?: RoomAccessState;
    }
  | {
      kind: 'host:kick';
      senderId: string;
      targetId: string;
      byName: string;
      reason: string;
      roomAccess?: RoomAccessState;
    }
  | {
      kind: 'participant:updated';
      senderId: string;
      participant: Participant;
    }
  | {
      kind: 'participant:left';
      senderId: string;
      participantId: string;
    }
  | {
      kind: 'chat:message';
      senderId: string;
      message: ChatMessage;
    }
  | {
      kind: 'reaction:event';
      senderId: string;
      reaction: ReactionEvent;
    }
  | {
      kind: 'caption:event';
      senderId: string;
      caption: CaptionEvent;
    }
  | {
      kind: 'rtc:signal';
      fromId: string;
      targetId: string;
      payload:
        | { type: 'webrtc:offer'; sdp: RTCSessionDescriptionInit }
        | { type: 'webrtc:answer'; sdp: RTCSessionDescriptionInit }
        | { type: 'webrtc:ice-candidate'; candidate: RTCIceCandidateInit };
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
  isCreator?: boolean;
  hostToken?: string | null;
  passwordProof?: string | null;
  initialRoomAccess?: RoomAccessState | null;
  onForceMute?: () => void;
  onJoinDenied?: (reason: 'wrong_password' | 'kicked', message: string) => void;
  onKicked?: (message: string) => void;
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
  isCreator = false,
  hostToken = null,
  passwordProof = null,
  initialRoomAccess = null,
  onForceMute,
  onJoinDenied,
  onKicked,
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
  const [adminNotice, setAdminNotice] = useState<string | null>(null);
  const [roomAccess, setRoomAccess] = useState<RoomAccessState>(() => {
    if (initialRoomAccess) return initialRoomAccess;
    return {
      hostId: isCreator ? participantId : null,
      accessMode: 'open',
      allowParticipantUnmute: true,
      version: isCreator ? 1 : 0,
      updatedAt: Date.now(),
    };
  });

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
  const seenEventIdsRef = useRef<Set<string>>(new Set());

  const roomAccessRef = useRef<RoomAccessState>(roomAccess);
  const hostTokenRef = useRef<string | null>(hostToken);
  const passwordProofRef = useRef<string | null>(passwordProof);
  const isCreatorRef = useRef<boolean>(isCreator);
  const onForceMuteRef = useRef(onForceMute);
  const onJoinDeniedRef = useRef(onJoinDenied);
  const onKickedRef = useRef(onKicked);
  const adminNoticeTimerRef = useRef<number | null>(null);
  const sawOpenRoomInSessionRef = useRef<boolean>(false);

  // Multi-transport participant & connection state
  const serverParticipantsRef = useRef<Map<string, Participant>>(new Map());
  const mqttParticipantsRef = useRef<Map<string, { participant: Participant; lastSeenAt: number }>>(new Map());
  const messagesRef = useRef<ChatMessage[]>([]);
  const wsConnectedRef = useRef(false);
  const httpConnectedRef = useRef(false);
  const mqttConnectedRef = useRef(false);
  const mqttPublishSignalRef = useRef<(msg: ClientWsMessage) => void>(() => {});
  const mqttPublishDirectRef = useRef<(pkt: BrowserBusPacket) => void>(() => {});

  localStreamRef.current = localStream;
  screenStreamRef.current = screenStream;
  mediaFlagsRef.current = { isMuted, isCameraOff, handRaised };
  identityRef.current = { displayName, avatarColor };
  hostTokenRef.current = hostToken;
  passwordProofRef.current = passwordProof;
  isCreatorRef.current = isCreator;
  onForceMuteRef.current = onForceMute;
  onJoinDeniedRef.current = onJoinDenied;
  onKickedRef.current = onKicked;

  const isAdmin = Boolean(roomAccess.hostId && roomAccess.hostId === participantId);

  const showAdminNotice = useCallback((text: string) => {
    setAdminNotice(text);
    if (adminNoticeTimerRef.current) {
      window.clearTimeout(adminNoticeTimerRef.current);
    }
    adminNoticeTimerRef.current = window.setTimeout(() => {
      setAdminNotice(null);
      adminNoticeTimerRef.current = null;
    }, 5000);
  }, []);

  const clearAdminNotice = useCallback(() => {
    setAdminNotice(null);
    if (adminNoticeTimerRef.current) {
      window.clearTimeout(adminNoticeTimerRef.current);
      adminNoticeTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!isCreator || !hostToken) return;
    let active = true;
    void sha256Hex(hostToken).then((hash) => {
      if (!active) return;
      const cur = roomAccessRef.current;
      if (cur.hostId === participantId && cur.hostTokenHash === hash) return;
      if (!cur.hostId || cur.hostId === participantId || !cur.hostTokenHash) {
        const next: RoomAccessState = {
          ...cur,
          hostId: participantId,
          hostTokenHash: hash,
          version: Math.max(cur.version, 1),
          updatedAt: Date.now(),
        };
        roomAccessRef.current = next;
        setRoomAccess(next);
      }
    });
    return () => {
      active = false;
    };
  }, [hostToken, isCreator, participantId]);

  const applyRoomAccessUpdate = useCallback(
    (incoming?: RoomAccessState | null, fromSenderId?: string) => {
      if (!incoming) return;
      const current = roomAccessRef.current;

      const incomingHasHash = Boolean(incoming.hostTokenHash);
      const currentHasHash = Boolean(current.hostTokenHash);
      const verifiedOverride = incomingHasHash && !currentHasHash && Boolean(incoming.hostId);

      // Reject unauthorized room access changes from non-host senders unless verified creator overrides unverified state
      if (
        !verifiedOverride &&
        fromSenderId &&
        current.hostId &&
        fromSenderId !== current.hostId
      ) {
        return;
      }
      if (currentHasHash && !incomingHasHash && incoming.hostId !== current.hostId) {
        return;
      }

      const shouldAdopt =
        verifiedOverride ||
        incoming.version > current.version ||
        (!current.hostId && Boolean(incoming.hostId)) ||
        (incoming.version === current.version && incoming.updatedAt > current.updatedAt);

      if (!shouldAdopt) return;

      // Verify guest password on initial join if room turns out to be password-restricted over MQTT
      const amHost = incoming.hostId === participantId || isCreatorRef.current;
      if (
        !amHost &&
        incoming.accessMode === 'password' &&
        incoming.passwordVerifier &&
        !sawOpenRoomInSessionRef.current
      ) {
        const proofOk = Boolean(
          passwordProofRef.current &&
            timingSafeEqualHex(passwordProofRef.current, incoming.passwordVerifier),
        );
        if (!proofOk) {
          onJoinDeniedRef.current?.(
            'wrong_password',
            'Esta sala é restrita. Informe a senha correta para participar.',
          );
          return;
        }
      }

      if (incoming.accessMode === 'open') {
        sawOpenRoomInSessionRef.current = true;
      }

      const merged: RoomAccessState = {
        ...incoming,
        hostTokenHash: incoming.hostTokenHash ?? (incoming.hostId === current.hostId ? current.hostTokenHash : undefined),
      };
      roomAccessRef.current = merged;
      setRoomAccess(merged);

      if (!amHost && merged.allowParticipantUnmute === false && !mediaFlagsRef.current.isMuted) {
        onForceMuteRef.current?.();
        localStreamRef.current?.getAudioTracks().forEach((t) => {
          t.enabled = false;
        });
        for (const peer of peersRef.current.values()) {
          for (const sender of peer.pc.getSenders()) {
            if (sender.track && sender.track.kind === 'audio') {
              sender.track.enabled = false;
            }
          }
        }
        mediaFlagsRef.current = { ...mediaFlagsRef.current, isMuted: true };
        showAdminNotice('O administrador bloqueou o uso do microfone nesta sala.');
      }
    },
    [participantId, showAdminNotice],
  );

  const syncConnectionBadge = useCallback(() => {
    if (wsConnectedRef.current || httpConnectedRef.current || mqttConnectedRef.current) {
      setConnectionState('connected');
      setServerError(null);
    } else {
      setConnectionState('reconnecting');
    }
  }, []);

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
    // 1. Direct browser-to-browser MQTT signaling (works across ais-dev, ais-pre, and mobile 4G)
    mqttPublishSignalRef.current(msg);

    // 2. Server.ts WebSocket or HTTP fallback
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

  const executeForceMute = useCallback(() => {
    mediaFlagsRef.current = { ...mediaFlagsRef.current, isMuted: true };
    onForceMuteRef.current?.();
    localStreamRef.current?.getAudioTracks().forEach((t) => {
      t.enabled = false;
    });
    for (const peer of peersRef.current.values()) {
      for (const sender of peer.pc.getSenders()) {
        if (sender.track && sender.track.kind === 'audio') {
          sender.track.enabled = false;
        }
      }
    }
    sendSignal({
      type: 'media:update',
      isMuted: true,
      isCameraOff: mediaFlagsRef.current.isCameraOff,
      isScreenSharing: Boolean(screenStreamRef.current),
      handRaised: mediaFlagsRef.current.handRaised,
    });
    void reconcileParticipantsRef.current();
  }, [sendSignal]);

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
      pc.addTransceiver('audio', { direction: 'sendrecv' });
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
      pc.addTransceiver('video', { direction: 'sendrecv' });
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
        peer.pc.onsignalingstatechange = null;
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
        needsRenegotiation: false,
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

      const runNegotiation = async () => {
        if (peerState.makingOffer || pc.signalingState !== 'stable') {
          peerState.needsRenegotiation = true;
          return;
        }
        try {
          peerState.makingOffer = true;
          peerState.needsRenegotiation = false;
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

      pc.onnegotiationneeded = () => {
        void runNegotiation();
      };

      pc.onsignalingstatechange = () => {
        if (pc.signalingState === 'stable' && peerState.needsRenegotiation && !peerState.makingOffer) {
          void runNegotiation();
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

  const reconcileParticipantsRef = useRef<() => Promise<void>>(async () => {});
  reconcileParticipantsRef.current = async () => {
    const mergedMap = new Map<string, Participant>();
    for (const p of serverParticipantsRef.current.values()) {
      mergedMap.set(p.id, p);
    }
    for (const entry of mqttParticipantsRef.current.values()) {
      const existing = mergedMap.get(entry.participant.id);
      mergedMap.set(
        entry.participant.id,
        existing ? { ...existing, ...entry.participant } : entry.participant,
      );
    }
    // Local participant flags are always authoritative
    mergedMap.set(participantId, buildSelfParticipant());

    const mergedList = Array.from(mergedMap.values()).sort(
      (a, b) => a.joinedAt - b.joinedAt || a.id.localeCompare(b.id),
    );
    setParticipants(mergedList);

    for (const existingPeerId of Array.from(peersRef.current.keys())) {
      if (!mergedMap.has(existingPeerId)) {
        closePeer(existingPeerId);
      }
    }

    for (const p of mergedList) {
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

  // Enforce mic lock locally whenever roomAccess forbids participant unmute
  useEffect(() => {
    if (!enabled) return;
    if (!isAdmin && !roomAccess.allowParticipantUnmute && !isMuted) {
      executeForceMute();
      showAdminNotice('O administrador bloqueou a reativação de microfone.');
    }
  }, [enabled, executeForceMute, isAdmin, isMuted, roomAccess.allowParticipantUnmute, showAdminNotice]);

  // Handle incoming server or browser-MQTT events uniformly
  const handleServerEventRef = useRef<(msg: ServerWsMessage) => Promise<void>>(async () => {});
  handleServerEventRef.current = async (msg: ServerWsMessage) => {
    if (msg.type === 'room:state') {
      applyRoomAccessUpdate(msg.roomAccess);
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

    if (msg.type === 'room:access-updated') {
      applyRoomAccessUpdate(msg.roomAccess);
      return;
    }

    if (msg.type === 'host:muted') {
      executeForceMute();
      if (msg.reason === 'all') {
        showAdminNotice(`${msg.byName} silenciou todos os microfones.`);
      } else if (msg.reason === 'locked') {
        showAdminNotice('O administrador bloqueou o microfone para participantes.');
      } else {
        showAdminNotice(`${msg.byName} desligou seu microfone.`);
      }
      return;
    }

    if (msg.type === 'host:kicked') {
      onKickedRef.current?.(msg.reason || 'Você foi removido desta sala pelo administrador.');
      return;
    }

    if (msg.type === 'join:denied') {
      onJoinDeniedRef.current?.(msg.reason, msg.message);
      return;
    }

    if (msg.type === 'participant:joined' || msg.type === 'participant:updated') {
      serverParticipantsRef.current.set(msg.participant.id, msg.participant);
      await reconcileParticipantsRef.current();
      return;
    }

    if (msg.type === 'participant:left') {
      serverParticipantsRef.current.delete(msg.participantId);
      mqttParticipantsRef.current.delete(msg.participantId);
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

  // Multi-transport connection: Direct Browser MQTT over WSS + Server WebSocket / HTTP fallback
  useEffect(() => {
    if (!enabled || !roomCode) return;
    isUnmountedRef.current = false;
    joinedAtRef.current = Date.now();
    serverParticipantsRef.current = new Map();
    mqttParticipantsRef.current = new Map();
    wsConnectedRef.current = false;
    httpConnectedRef.current = false;
    mqttConnectedRef.current = false;
    setConnectionState('connecting');

    // --- 1. Direct Browser MQTT over WSS ---
    const cleanRoom = roomCode.toLowerCase().replace(/[^a-z0-9]/g, '');
    const roomTopic = `${MQTT_TOPIC_PREFIX}/${cleanRoom}`;
    let mqttClient: MqttClient | null = null;
    let mqttBrokerIdx = 0;
    let mqttFallbackTimer: number | null = null;
    let pendingMqttPackets: BrowserBusPacket[] = [];

    const publishBrowserPacket = (pkt: BrowserBusPacket) => {
      const qos: 0 | 1 =
        pkt.kind === 'host:mute' || pkt.kind === 'host:kick' || pkt.kind === 'room:access' ? 1 : 0;
      if (mqttClient && mqttClient.connected) {
        mqttClient.publish(roomTopic, JSON.stringify(pkt), { qos });
      } else if (pkt.kind !== 'heartbeat' && pkt.kind !== 'lobby:peek') {
        pendingMqttPackets.push(pkt);
        if (pendingMqttPackets.length > 80) {
          pendingMqttPackets = pendingMqttPackets.slice(-80);
        }
      }
    };
    mqttPublishDirectRef.current = publishBrowserPacket;

    mqttPublishSignalRef.current = (msg: ClientWsMessage) => {
      if (msg.type === 'ping' || msg.type === 'join') return;

      if (msg.type === 'media:update') {
        publishBrowserPacket({
          kind: 'participant:updated',
          senderId: participantId,
          participant: buildSelfParticipant(),
        });
        return;
      }

      if (msg.type === 'chat:send') {
        publishBrowserPacket({
          kind: 'chat:message',
          senderId: participantId,
          message: {
            id: msg.id,
            senderId: participantId,
            senderName: identityRef.current.displayName || 'Convidado',
            text: msg.text,
            timestamp: Date.now(),
          },
        });
        return;
      }

      if (msg.type === 'reaction:send') {
        publishBrowserPacket({
          kind: 'reaction:event',
          senderId: participantId,
          reaction: {
            id: msg.id || `${participantId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            senderId: participantId,
            senderName: identityRef.current.displayName || 'Convidado',
            emoji: msg.emoji,
            timestamp: Date.now(),
          },
        });
        return;
      }

      if (msg.type === 'caption:send') {
        publishBrowserPacket({
          kind: 'caption:event',
          senderId: participantId,
          caption: {
            id: msg.id || `${participantId}-${Date.now()}`,
            senderId: participantId,
            senderName: identityRef.current.displayName || 'Convidado',
            text: msg.text,
            isFinal: msg.isFinal,
            timestamp: Date.now(),
          },
        });
        return;
      }

      if (msg.type === 'webrtc:offer') {
        publishBrowserPacket({
          kind: 'rtc:signal',
          fromId: participantId,
          targetId: msg.targetId,
          payload: { type: 'webrtc:offer', sdp: serializeSdp(msg.sdp) },
        });
        return;
      }

      if (msg.type === 'webrtc:answer') {
        publishBrowserPacket({
          kind: 'rtc:signal',
          fromId: participantId,
          targetId: msg.targetId,
          payload: { type: 'webrtc:answer', sdp: serializeSdp(msg.sdp) },
        });
        return;
      }

      if (msg.type === 'webrtc:ice-candidate') {
        publishBrowserPacket({
          kind: 'rtc:signal',
          fromId: participantId,
          targetId: msg.targetId,
          payload: { type: 'webrtc:ice-candidate', candidate: msg.candidate },
        });
      }
    };

    const connectBrowserMqtt = () => {
      if (isUnmountedRef.current) return;
      if (mqttFallbackTimer) {
        window.clearTimeout(mqttFallbackTimer);
        mqttFallbackTimer = null;
      }
      if (mqttClient) {
        try {
          mqttClient.end(true);
        } catch {
          // ignore
        }
        mqttClient = null;
      }

      const brokerUrl = BROWSER_MQTT_BROKERS[mqttBrokerIdx % BROWSER_MQTT_BROKERS.length];
      let settled = false;

      const client = mqtt.connect(brokerUrl, {
        clientId: `rda-cli-${participantId.slice(0, 8)}-${Math.random().toString(36).slice(2, 7)}`,
        clean: true,
        connectTimeout: 6000,
        reconnectPeriod: 2000,
        keepalive: 25,
      });
      mqttClient = client;

      mqttFallbackTimer = window.setTimeout(() => {
        if (!settled && !client.connected && !isUnmountedRef.current) {
          mqttBrokerIdx += 1;
          connectBrowserMqtt();
        }
      }, 6500);

      client.on('connect', () => {
        if (isUnmountedRef.current || mqttClient !== client) return;
        settled = true;
        if (mqttFallbackTimer) {
          window.clearTimeout(mqttFallbackTimer);
          mqttFallbackTimer = null;
        }
        mqttConnectedRef.current = true;
        syncConnectionBadge();

        client.subscribe(roomTopic, { qos: 0 }, () => {
          if (isUnmountedRef.current || !client.connected) return;
          publishBrowserPacket({
            kind: 'hello',
            senderId: participantId,
            participant: buildSelfParticipant(),
            roomAccess: roomAccessRef.current,
          });
          const queued = pendingMqttPackets.splice(0, pendingMqttPackets.length);
          for (const pkt of queued) {
            publishBrowserPacket(pkt);
          }
        });
      });

      client.on('offline', () => {
        if (isUnmountedRef.current) return;
        mqttConnectedRef.current = false;
        syncConnectionBadge();
      });

      client.on('close', () => {
        if (isUnmountedRef.current) return;
        mqttConnectedRef.current = false;
        syncConnectionBadge();
      });

      client.on('message', (_topic, payload) => {
        if (isUnmountedRef.current) return;
        let pkt: BrowserBusPacket;
        try {
          pkt = JSON.parse(payload.toString()) as BrowserBusPacket;
        } catch {
          return;
        }
        if (!pkt || typeof pkt !== 'object') return;

        if ('senderId' in pkt && pkt.senderId === participantId) return;
        if (pkt.kind === 'rtc:signal' && pkt.fromId === participantId) return;

        const now = Date.now();

        if (pkt.kind === 'lobby:peek') {
          publishBrowserPacket({
            kind: 'presence:reply',
            senderId: participantId,
            targetId: pkt.senderId,
            participant: buildSelfParticipant(),
            messages: [],
            roomAccess: roomAccessRef.current,
          });
          return;
        }

        if (pkt.kind === 'hello') {
          applyRoomAccessUpdate(pkt.roomAccess, pkt.senderId);
          mqttParticipantsRef.current.set(pkt.participant.id, {
            participant: pkt.participant,
            lastSeenAt: now,
          });
          publishBrowserPacket({
            kind: 'presence:reply',
            senderId: participantId,
            targetId: pkt.participant.id,
            participant: buildSelfParticipant(),
            messages: messagesRef.current.slice(-50),
            roomAccess: roomAccessRef.current,
          });
          void reconcileParticipantsRef.current();
          return;
        }

        if (pkt.kind === 'presence:reply') {
          if (pkt.targetId && pkt.targetId !== participantId) return;
          applyRoomAccessUpdate(pkt.roomAccess, pkt.senderId);
          mqttParticipantsRef.current.set(pkt.participant.id, {
            participant: pkt.participant,
            lastSeenAt: now,
          });
          if (Array.isArray(pkt.messages) && pkt.messages.length > 0) {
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
          void reconcileParticipantsRef.current();
          return;
        }

        if (pkt.kind === 'room:access') {
          applyRoomAccessUpdate(pkt.roomAccess, pkt.senderId);
          return;
        }

        if (pkt.kind === 'host:mute') {
          if (pkt.roomAccess) {
            applyRoomAccessUpdate(pkt.roomAccess, pkt.senderId);
          }
          if (roomAccessRef.current.hostId && pkt.senderId !== roomAccessRef.current.hostId) {
            return;
          }
          if (!pkt.targetId || pkt.targetId === participantId) {
            executeForceMute();
            if (pkt.reason === 'all') {
              showAdminNotice(`${pkt.byName} silenciou todos os microfones.`);
            } else if (pkt.reason === 'locked') {
              showAdminNotice('O administrador bloqueou o microfone para participantes.');
            } else {
              showAdminNotice(`${pkt.byName} desligou seu microfone.`);
            }
          }
          return;
        }

        if (pkt.kind === 'host:kick') {
          if (pkt.roomAccess) {
            applyRoomAccessUpdate(pkt.roomAccess, pkt.senderId);
          }
          if (roomAccessRef.current.hostId && pkt.senderId !== roomAccessRef.current.hostId) {
            return;
          }
          if (pkt.targetId === participantId) {
            onKickedRef.current?.(pkt.reason || 'Você foi removido desta sala pelo administrador.');
          } else {
            mqttParticipantsRef.current.delete(pkt.targetId);
            serverParticipantsRef.current.delete(pkt.targetId);
            void reconcileParticipantsRef.current();
          }
          return;
        }

        if (pkt.kind === 'heartbeat' || pkt.kind === 'participant:updated') {
          if (pkt.kind === 'heartbeat' && pkt.roomAccess) {
            applyRoomAccessUpdate(pkt.roomAccess, pkt.senderId);
          }
          mqttParticipantsRef.current.set(pkt.participant.id, {
            participant: pkt.participant,
            lastSeenAt: now,
          });
          void reconcileParticipantsRef.current();
          return;
        }

        if (pkt.kind === 'participant:left') {
          mqttParticipantsRef.current.delete(pkt.participantId);
          serverParticipantsRef.current.delete(pkt.participantId);
          void reconcileParticipantsRef.current();
          return;
        }

        if (pkt.kind === 'chat:message') {
          void handleServerEventRef.current({
            type: 'chat:message',
            message: pkt.message,
          });
          return;
        }

        if (pkt.kind === 'reaction:event') {
          void handleServerEventRef.current({
            type: 'reaction:event',
            reaction: pkt.reaction,
          });
          return;
        }

        if (pkt.kind === 'caption:event') {
          void handleServerEventRef.current({
            type: 'caption:event',
            caption: pkt.caption,
          });
          return;
        }

        if (pkt.kind === 'rtc:signal') {
          if (pkt.targetId !== participantId) return;
          if (pkt.payload.type === 'webrtc:offer') {
            void handleServerEventRef.current({
              type: 'webrtc:offer',
              fromId: pkt.fromId,
              sdp: pkt.payload.sdp,
            });
          } else if (pkt.payload.type === 'webrtc:answer') {
            void handleServerEventRef.current({
              type: 'webrtc:answer',
              fromId: pkt.fromId,
              sdp: pkt.payload.sdp,
            });
          } else {
            void handleServerEventRef.current({
              type: 'webrtc:ice-candidate',
              fromId: pkt.fromId,
              candidate: pkt.payload.candidate,
            });
          }
        }
      });

      client.on('error', () => {
        // fallback timer / reconnectPeriod handles failover
      });
    };

    connectBrowserMqtt();

    const mqttHeartbeatInterval = window.setInterval(() => {
      if (mqttClient && mqttClient.connected) {
        publishBrowserPacket({
          kind: 'heartbeat',
          senderId: participantId,
          participant: buildSelfParticipant(),
          roomAccess: roomAccessRef.current,
        });
      }
      const now = Date.now();
      let pruned = false;
      for (const [id, entry] of mqttParticipantsRef.current.entries()) {
        if (id !== participantId && now - entry.lastSeenAt > MQTT_PEER_TTL_MS) {
          mqttParticipantsRef.current.delete(id);
          pruned = true;
        }
      }
      if (pruned) {
        void reconcileParticipantsRef.current();
      }
    }, 4000);

    // --- 2. Server.ts WebSocket + HTTP Sync Transport (bonus when same backend supports it) ---
    let httpFailureCount = 0;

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
            passwordProof: passwordProofRef.current || undefined,
            hostToken: hostTokenRef.current || undefined,
            isCreator: isCreatorRef.current,
            initialAccessMode: roomAccessRef.current.accessMode,
            initialPasswordSalt: roomAccessRef.current.passwordSalt,
            initialPasswordVerifier: roomAccessRef.current.passwordVerifier,
            events: outgoing,
          }),
        });
        const contentType = res.headers.get('content-type') || '';
        if (res.status === 403 && contentType.includes('application/json')) {
          const denied = (await res.json()) as {
            denied?: boolean;
            reason?: 'wrong_password' | 'kicked';
            message?: string;
            roomAccess?: RoomAccessState;
          };
          if (denied.roomAccess) {
            applyRoomAccessUpdate(denied.roomAccess);
          }
          if (denied.denied) {
            onJoinDeniedRef.current?.(
              denied.reason || 'wrong_password',
              denied.message || 'Acesso negado à sala.',
            );
            return;
          }
        }
        if (!res.ok || !contentType.includes('application/json')) {
          httpFailureCount += 1;
          httpConnectedRef.current = false;
          if (!mqttConnectedRef.current && outgoing.length > 0) {
            pendingHttpEventsRef.current.unshift(...outgoing);
          }
          syncConnectionBadge();
          return;
        }
        const data = (await res.json()) as {
          roomCode: string;
          participants: Participant[];
          messages: ChatMessage[];
          roomAccess: RoomAccessState;
          events: ServerWsMessage[];
        };
        httpFailureCount = 0;
        httpConnectedRef.current = true;
        syncConnectionBadge();

        await handleServerEventRef.current({
          type: 'room:state',
          roomCode: data.roomCode,
          participants: data.participants,
          messages: data.messages,
          roomAccess: data.roomAccess,
        });

        for (const evt of data.events) {
          await handleServerEventRef.current(evt);
        }
      } catch {
        httpFailureCount += 1;
        httpConnectedRef.current = false;
        if (!mqttConnectedRef.current && outgoing.length > 0) {
          pendingHttpEventsRef.current.unshift(...outgoing);
        }
        syncConnectionBadge();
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
        httpFailureCount = 0;
        syncConnectionBadge();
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
            passwordProof: passwordProofRef.current || undefined,
            hostToken: hostTokenRef.current || undefined,
            isCreator: isCreatorRef.current,
            initialAccessMode: roomAccessRef.current.accessMode,
            initialPasswordSalt: roomAccessRef.current.passwordSalt,
            initialPasswordVerifier: roomAccessRef.current.passwordVerifier,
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
        syncConnectionBadge();
        if (httpFailureCount < 3) {
          void runHttpSync();
        }
        reconnectTimerRef.current = window.setTimeout(connectWs, 5000);
      };

      ws.onerror = () => {
        // close handler handles cleanup
      };
    };

    connectWs();

    const initialHttpTimer = window.setTimeout(() => {
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        void runHttpSync();
      }
    }, 650);

    const httpPollInterval = window.setInterval(() => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) return;
      // Back off HTTP polling if the current host (e.g. static preview) doesn't serve /api
      if (httpFailureCount >= 3 && mqttConnectedRef.current) return;
      void runHttpSync();
    }, 1500);

    const pingInterval = window.setInterval(() => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'ping' } satisfies ClientWsMessage));
      }
    }, 20000);

    const handleBeforeUnload = () => {
      publishBrowserPacket({
        kind: 'participant:left',
        senderId: participantId,
        participantId,
      });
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
      publishBrowserPacket({
        kind: 'participant:left',
        senderId: participantId,
        participantId,
      });
      mqttPublishSignalRef.current = () => {};
      mqttPublishDirectRef.current = () => {};
      if (mqttFallbackTimer) {
        window.clearTimeout(mqttFallbackTimer);
      }
      window.clearInterval(mqttHeartbeatInterval);
      if (mqttClient) {
        try {
          mqttClient.end(true);
        } catch {
          // ignore
        }
        mqttClient = null;
      }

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
  }, [applyRoomAccessUpdate, buildSelfParticipant, closePeer, enabled, executeForceMute, getOrCreatePeer, participantId, roomCode, showAdminNotice, syncConnectionBadge]);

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

  const muteParticipant = useCallback(
    (targetId: string) => {
      if (roomAccessRef.current.hostId !== participantId || !targetId || targetId === participantId) {
        return;
      }
      const adminName = identityRef.current.displayName || 'Administrador';
      sendSignal({
        type: 'host:mute-participant',
        targetId,
        hostToken: hostTokenRef.current || undefined,
      });
      mqttPublishDirectRef.current({
        kind: 'host:mute',
        senderId: participantId,
        targetId,
        byName: adminName,
        reason: 'single',
        roomAccess: roomAccessRef.current,
      });
      // Optimistically reflect muted icon on local host UI
      const remoteEntry = mqttParticipantsRef.current.get(targetId);
      if (remoteEntry) {
        mqttParticipantsRef.current.set(targetId, {
          ...remoteEntry,
          participant: { ...remoteEntry.participant, isMuted: true },
        });
      }
      const serverEntry = serverParticipantsRef.current.get(targetId);
      if (serverEntry) {
        serverParticipantsRef.current.set(targetId, { ...serverEntry, isMuted: true });
      }
      void reconcileParticipantsRef.current();
    },
    [participantId, sendSignal],
  );

  const muteAllParticipants = useCallback(() => {
    if (roomAccessRef.current.hostId !== participantId) return;
    const adminName = identityRef.current.displayName || 'Administrador';
    sendSignal({
      type: 'host:mute-all',
      hostToken: hostTokenRef.current || undefined,
    });
    mqttPublishDirectRef.current({
      kind: 'host:mute',
      senderId: participantId,
      byName: adminName,
      reason: 'all',
      roomAccess: roomAccessRef.current,
    });
    for (const [id, entry] of mqttParticipantsRef.current.entries()) {
      if (id !== participantId) {
        mqttParticipantsRef.current.set(id, {
          ...entry,
          participant: { ...entry.participant, isMuted: true },
        });
      }
    }
    for (const [id, p] of serverParticipantsRef.current.entries()) {
      if (id !== participantId) {
        serverParticipantsRef.current.set(id, { ...p, isMuted: true });
      }
    }
    void reconcileParticipantsRef.current();
  }, [participantId, sendSignal]);

  const setAllowParticipantUnmute = useCallback(
    (allow: boolean) => {
      if (roomAccessRef.current.hostId !== participantId) return;
      const adminName = identityRef.current.displayName || 'Administrador';
      const nextAccess: RoomAccessState = {
        ...roomAccessRef.current,
        allowParticipantUnmute: allow,
        version: roomAccessRef.current.version + 1,
        updatedAt: Date.now(),
      };
      roomAccessRef.current = nextAccess;
      setRoomAccess(nextAccess);

      sendSignal({
        type: 'host:set-allow-unmute',
        allowParticipantUnmute: allow,
        hostToken: hostTokenRef.current || undefined,
      });
      mqttPublishDirectRef.current({
        kind: 'room:access',
        senderId: participantId,
        roomAccess: nextAccess,
      });
      if (!allow) {
        mqttPublishDirectRef.current({
          kind: 'host:mute',
          senderId: participantId,
          byName: adminName,
          reason: 'locked',
          roomAccess: nextAccess,
        });
      }
    },
    [participantId, sendSignal],
  );

  const updateRoomAccess = useCallback(
    async (accessMode: RoomAccessMode, password?: string) => {
      if (roomAccessRef.current.hostId !== participantId) return;

      let passwordSalt: string | undefined;
      let passwordVerifier: string | undefined;

      if (accessMode === 'password') {
        const cleanPass = (password || '').trim();
        if (!cleanPass) {
          throw new Error('Digite uma senha para restringir a sala.');
        }
        passwordSalt = generateRandomHex(16);
        passwordVerifier = await computeRoomPasswordVerifier(roomCode, passwordSalt, cleanPass);
      }

      const nextAccess: RoomAccessState = {
        ...roomAccessRef.current,
        hostId: participantId,
        accessMode,
        passwordSalt,
        passwordVerifier,
        version: roomAccessRef.current.version + 1,
        updatedAt: Date.now(),
      };
      roomAccessRef.current = nextAccess;
      setRoomAccess(nextAccess);

      sendSignal({
        type: 'host:update-access',
        accessMode,
        passwordSalt,
        passwordVerifier,
        hostToken: hostTokenRef.current || undefined,
      });
      mqttPublishDirectRef.current({
        kind: 'room:access',
        senderId: participantId,
        roomAccess: nextAccess,
      });

      void fetch(`/api/rooms/${encodeURIComponent(roomCode)}/access`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          participantId,
          hostToken: hostTokenRef.current || undefined,
          accessMode,
          passwordSalt,
          passwordVerifier,
        }),
      }).catch(() => {});
    },
    [participantId, roomCode, sendSignal],
  );

  const kickParticipant = useCallback(
    (targetId: string) => {
      if (roomAccessRef.current.hostId !== participantId || !targetId || targetId === participantId) {
        return;
      }
      const adminName = identityRef.current.displayName || 'Administrador';
      sendSignal({
        type: 'host:kick-participant',
        targetId,
        hostToken: hostTokenRef.current || undefined,
      });
      mqttPublishDirectRef.current({
        kind: 'host:kick',
        senderId: participantId,
        targetId,
        byName: adminName,
        reason: 'Você foi removido desta sala pelo administrador.',
        roomAccess: roomAccessRef.current,
      });
      mqttParticipantsRef.current.delete(targetId);
      serverParticipantsRef.current.delete(targetId);
      void reconcileParticipantsRef.current();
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
    roomAccess,
    isAdmin,
    adminNotice,
    clearAdminNotice,
    sendChatMessage,
    sendReaction,
    muteParticipant,
    muteAllParticipants,
    setAllowParticipantUnmute,
    updateRoomAccess,
    kickParticipant,
  };
}
