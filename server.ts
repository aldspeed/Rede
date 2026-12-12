import crypto from 'crypto';
import express from 'express';
import http from 'http';
import mqtt, { type MqttClient } from 'mqtt';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import type {
  CaptionEvent,
  ChatMessage,
  ClientWsMessage,
  Participant,
  ReactionEvent,
  RoomAccessMode,
  RoomAccessState,
  ServerWsMessage,
} from './src/types/meeting.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const MAX_CHAT_HISTORY = 200;
const HTTP_CLIENT_TTL_MS = 15000;
const REMOTE_PARTICIPANT_TTL_MS = 18000;
const EMPTY_PROTECTED_ROOM_TTL_MS = 30 * 60 * 1000;
const ROOM_CODE_REGEX = /^[a-z0-9-]{3,36}$/;

const INSTANCE_ID =
  typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `inst-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const BUS_TOPIC_PREFIX = 'rda-discipulos/v1-6735871d/rooms';
const MQTT_BROKERS = [
  'mqtts://broker.emqx.io:8883',
  'mqtts://broker.hivemq.com:8883',
  'mqtts://test.mosquitto.org:8883',
];

interface ConnectedClient {
  ws: WebSocket | null;
  participant: Participant;
  roomCode: string;
  transport: 'ws' | 'http';
  lastSeenAt: number;
  pendingEvents: ServerWsMessage[];
}

interface RemoteParticipantEntry {
  participant: Participant;
  origin: string;
  lastSeenAt: number;
}

interface ServerRoom {
  roomCode: string;
  clients: Map<string, ConnectedClient>;
  remoteParticipants: Map<string, RemoteParticipantEntry>;
  messages: ChatMessage[];
  createdAt: number;
  hostId: string | null;
  hostTokenHash: string | null;
  accessMode: RoomAccessMode;
  allowParticipantUnmute: boolean;
  passwordSalt?: string;
  passwordVerifier?: string;
  accessVersion: number;
  accessUpdatedAt: number;
  kickedIds: Set<string>;
}

type BusPacket =
  | {
      type: 'presence:request';
      origin: string;
      roomCode: string;
    }
  | {
      type: 'presence:sync';
      origin: string;
      roomCode: string;
      participants: Participant[];
      messages: ChatMessage[];
      roomAccess?: RoomAccessState;
    }
  | {
      type: 'room:access-updated';
      origin: string;
      roomCode: string;
      roomAccess: RoomAccessState;
    }
  | {
      type: 'host:mute';
      origin: string;
      roomCode: string;
      targetId?: string;
      byName: string;
      reason: 'single' | 'all' | 'locked';
    }
  | {
      type: 'host:kick';
      origin: string;
      roomCode: string;
      targetId: string;
      byName: string;
      reason: string;
    }
  | {
      type: 'participant:joined';
      origin: string;
      roomCode: string;
      participant: Participant;
    }
  | {
      type: 'participant:updated';
      origin: string;
      roomCode: string;
      participant: Participant;
    }
  | {
      type: 'participant:left';
      origin: string;
      roomCode: string;
      participantId: string;
    }
  | {
      type: 'chat:message';
      origin: string;
      roomCode: string;
      message: ChatMessage;
    }
  | {
      type: 'reaction:event';
      origin: string;
      roomCode: string;
      reaction: ReactionEvent;
    }
  | {
      type: 'caption:event';
      origin: string;
      roomCode: string;
      caption: CaptionEvent;
    }
  | {
      type: 'rtc:signal';
      origin: string;
      roomCode: string;
      fromId: string;
      targetId: string;
      payload:
        | { type: 'webrtc:offer'; sdp: RTCSessionDescriptionInit }
        | { type: 'webrtc:answer'; sdp: RTCSessionDescriptionInit }
        | { type: 'webrtc:ice-candidate'; candidate: RTCIceCandidateInit };
    };

const rooms = new Map<string, ServerRoom>();
let mqttClient: MqttClient | null = null;
let brokerIndex = 0;

function normalizeRoomCode(raw: string): string {
  const compact = raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');

  const alnumOnly = compact.replace(/-/g, '');
  if (!compact.includes('-') && alnumOnly.length === 10) {
    return `${alnumOnly.slice(0, 3)}-${alnumOnly.slice(3, 7)}-${alnumOnly.slice(7, 10)}`;
  }
  return compact.slice(0, 36);
}

function generateRoomCode(): string {
  const chars = 'abcdefghijkmnpqrstuvwxyz23456789';
  const segment = (len: number) => {
    let out = '';
    for (let i = 0; i < len; i += 1) {
      out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
  };
  return `${segment(3)}-${segment(4)}-${segment(3)}`;
}

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, maxLen);
}

function sendToClient(client: ConnectedClient, payload: ServerWsMessage) {
  if (client.ws && client.ws.readyState === WebSocket.OPEN) {
    client.ws.send(JSON.stringify(payload));
    return;
  }
  client.pendingEvents.push(payload);
  if (client.pendingEvents.length > 120) {
    client.pendingEvents = client.pendingEvents.slice(-120);
  }
}

function broadcastToLocalClients(
  room: ServerRoom,
  payload: ServerWsMessage,
  excludeParticipantId?: string,
) {
  for (const [id, client] of room.clients.entries()) {
    if (excludeParticipantId && id === excludeParticipantId) continue;
    sendToClient(client, payload);
  }
}

function getLocalParticipants(room: ServerRoom): Participant[] {
  return Array.from(room.clients.values()).map((c) => c.participant);
}

function getAllRoomParticipants(room: ServerRoom): Participant[] {
  const byId = new Map<string, Participant>();
  for (const entry of room.remoteParticipants.values()) {
    byId.set(entry.participant.id, entry.participant);
  }
  for (const client of room.clients.values()) {
    byId.set(client.participant.id, client.participant);
  }
  return Array.from(byId.values()).sort(
    (a, b) => a.joinedAt - b.joinedAt || a.id.localeCompare(b.id),
  );
}

function sha256HexServer(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isValidHex64(val: unknown): val is string {
  return typeof val === 'string' && /^[a-f0-9]{64}$/i.test(val);
}

function isValidSalt(val: unknown): val is string {
  return typeof val === 'string' && /^[a-f0-9]{16,64}$/i.test(val);
}

function serializeRoomAccess(room: ServerRoom): RoomAccessState {
  return {
    hostId: room.hostId,
    hostTokenHash: room.hostTokenHash || undefined,
    accessMode: room.accessMode,
    allowParticipantUnmute: room.allowParticipantUnmute,
    passwordSalt: room.accessMode === 'password' ? room.passwordSalt : undefined,
    passwordVerifier: room.accessMode === 'password' ? room.passwordVerifier : undefined,
    version: room.accessVersion,
    updatedAt: room.accessUpdatedAt,
  };
}

function isAuthorizedHost(room: ServerRoom, participantId: string, hostToken?: string): boolean {
  if (!room.hostId || !participantId || room.hostId !== participantId) {
    return false;
  }
  if (room.hostTokenHash) {
    if (!hostToken || typeof hostToken !== 'string') return false;
    return timingSafeEqualStr(sha256HexServer(hostToken), room.hostTokenHash);
  }
  return true;
}

function canParticipantEnterRoom(
  room: ServerRoom,
  participantId: string,
  opts?: { passwordProof?: string; hostToken?: string },
): { allowed: boolean; reason?: 'wrong_password' | 'kicked'; message?: string } {
  if (participantId && room.kickedIds.has(participantId)) {
    return {
      allowed: false,
      reason: 'kicked',
      message: 'Você foi removido desta sala pelo administrador.',
    };
  }
  if (room.accessMode === 'open') {
    return { allowed: true };
  }
  if (participantId && isAuthorizedHost(room, participantId, opts?.hostToken)) {
    return { allowed: true };
  }
  if (
    room.passwordVerifier &&
    opts?.passwordProof &&
    timingSafeEqualStr(opts.passwordProof, room.passwordVerifier)
  ) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason: 'wrong_password',
    message: 'Esta sala é restrita. Informe a senha correta para entrar.',
  };
}

function applyIncomingRoomAccess(room: ServerRoom, incoming?: RoomAccessState): boolean {
  if (!incoming) return false;
  const incomingHasHash = isValidHex64(incoming.hostTokenHash);
  const currentHasHash = Boolean(room.hostTokenHash);
  const verifiedOverride = incomingHasHash && !currentHasHash && Boolean(incoming.hostId);
  const rejectUnverifiedOverwrite = currentHasHash && !incomingHasHash && incoming.hostId !== room.hostId;
  if (rejectUnverifiedOverwrite) return false;

  const shouldAdopt =
    verifiedOverride ||
    incoming.version > room.accessVersion ||
    (!room.hostId && Boolean(incoming.hostId)) ||
    (incoming.version === room.accessVersion && incoming.updatedAt > room.accessUpdatedAt);
  if (!shouldAdopt) return false;

  room.hostId = incoming.hostId;
  if (incomingHasHash) {
    room.hostTokenHash = incoming.hostTokenHash!;
  }
  room.accessMode = incoming.accessMode === 'password' ? 'password' : 'open';
  room.allowParticipantUnmute = incoming.allowParticipantUnmute !== false;
  if (room.accessMode === 'password' && incoming.passwordSalt && incoming.passwordVerifier) {
    room.passwordSalt = incoming.passwordSalt;
    room.passwordVerifier = incoming.passwordVerifier;
  } else {
    room.accessMode = 'open';
    room.passwordSalt = undefined;
    room.passwordVerifier = undefined;
  }
  room.accessVersion = Math.max(room.accessVersion, incoming.version || 0);
  room.accessUpdatedAt = Math.max(room.accessUpdatedAt, incoming.updatedAt || Date.now());
  return true;
}

function forceMuteLocalParticipants(
  room: ServerRoom,
  opts: { targetId?: string; byName: string; reason: 'single' | 'all' | 'locked' },
) {
  for (const [id, client] of room.clients.entries()) {
    if (opts.targetId && id !== opts.targetId) continue;
    if (!opts.targetId && id === room.hostId) continue;
    if (!client.participant.isMuted) {
      client.participant.isMuted = true;
      const updated = { ...client.participant };
      broadcastToLocalClients(room, {
        type: 'participant:updated',
        participant: updated,
      });
      publishRoomBus(room.roomCode, {
        type: 'participant:updated',
        origin: INSTANCE_ID,
        roomCode: room.roomCode,
        participant: updated,
      });
    }
    sendToClient(client, {
      type: 'host:muted',
      byName: opts.byName,
      reason: opts.reason,
    });
  }
}

function getOrCreateRoom(roomCode: string): ServerRoom {
  let room = rooms.get(roomCode);
  if (!room) {
    const now = Date.now();
    room = {
      roomCode,
      clients: new Map(),
      remoteParticipants: new Map(),
      messages: [],
      createdAt: now,
      hostId: null,
      hostTokenHash: null,
      accessMode: 'open',
      allowParticipantUnmute: true,
      accessVersion: 0,
      accessUpdatedAt: now,
      kickedIds: new Set(),
    };
    rooms.set(roomCode, room);
  }
  return room;
}

function publishRoomBus(roomCode: string, packet: BusPacket) {
  if (!mqttClient || !mqttClient.connected) return;
  const topic = `${BUS_TOPIC_PREFIX}/${roomCode}`;
  mqttClient.publish(topic, JSON.stringify(packet), { qos: 0 });
}

function broadcastPresenceSync(room: ServerRoom) {
  const localParticipants = getLocalParticipants(room);
  if (localParticipants.length === 0 && !room.hostId && room.accessMode === 'open') return;
  publishRoomBus(room.roomCode, {
    type: 'presence:sync',
    origin: INSTANCE_ID,
    roomCode: room.roomCode,
    participants: localParticipants,
    messages: room.messages.slice(-60),
    roomAccess: serializeRoomAccess(room),
  });
}

function cleanupRoomIfEmpty(room: ServerRoom) {
  if (room.clients.size === 0 && room.remoteParticipants.size === 0) {
    const hasProtection = Boolean(room.hostId || room.accessMode === 'password');
    const age = Date.now() - Math.max(room.createdAt, room.accessUpdatedAt);
    if (!hasProtection || age > EMPTY_PROTECTED_ROOM_TTL_MS) {
      rooms.delete(room.roomCode);
    }
  }
}

function pruneStaleClients(room: ServerRoom) {
  const now = Date.now();
  for (const [id, client] of room.clients.entries()) {
    if (client.transport === 'http' && now - client.lastSeenAt > HTTP_CLIENT_TTL_MS) {
      room.clients.delete(id);
      broadcastToLocalClients(room, {
        type: 'participant:left',
        participantId: id,
      });
      publishRoomBus(room.roomCode, {
        type: 'participant:left',
        origin: INSTANCE_ID,
        roomCode: room.roomCode,
        participantId: id,
      });
    }
  }

  for (const [id, remote] of room.remoteParticipants.entries()) {
    if (now - remote.lastSeenAt > REMOTE_PARTICIPANT_TTL_MS) {
      room.remoteParticipants.delete(id);
      broadcastToLocalClients(room, {
        type: 'participant:left',
        participantId: id,
      });
    }
  }

  cleanupRoomIfEmpty(room);
}

function participantsDiffer(a: Participant, b: Participant): boolean {
  return (
    a.name !== b.name ||
    a.isMuted !== b.isMuted ||
    a.isCameraOff !== b.isCameraOff ||
    a.isScreenSharing !== b.isScreenSharing ||
    a.handRaised !== b.handRaised ||
    a.avatarColor !== b.avatarColor
  );
}

function handleBusPacket(packet: BusPacket) {
  if (!packet || typeof packet !== 'object' || packet.origin === INSTANCE_ID) return;
  const code = normalizeRoomCode(packet.roomCode || '');
  if (!ROOM_CODE_REGEX.test(code)) return;

  if (packet.type === 'presence:request') {
    const room = rooms.get(code);
    if (room && (room.clients.size > 0 || room.hostId || room.accessMode === 'password')) {
      broadcastPresenceSync(room);
    }
    return;
  }

  if (packet.type === 'presence:sync') {
    const hasIncoming =
      (Array.isArray(packet.participants) && packet.participants.length > 0) ||
      Boolean(packet.roomAccess?.hostId) ||
      packet.roomAccess?.accessMode === 'password';
    let room = rooms.get(code);
    if (!room && !hasIncoming) return;
    if (!room) {
      room = getOrCreateRoom(code);
    }

    if (applyIncomingRoomAccess(room, packet.roomAccess)) {
      broadcastToLocalClients(room, {
        type: 'room:access-updated',
        roomAccess: serializeRoomAccess(room),
      });
    }

    const now = Date.now();
    const incomingIds = new Set<string>();

    for (const p of packet.participants) {
      if (!p?.id || room.clients.has(p.id)) continue;
      incomingIds.add(p.id);
      const prev = room.remoteParticipants.get(p.id);
      room.remoteParticipants.set(p.id, {
        participant: p,
        origin: packet.origin,
        lastSeenAt: now,
      });
      if (!prev) {
        broadcastToLocalClients(room, {
          type: 'participant:joined',
          participant: p,
        });
      } else if (participantsDiffer(prev.participant, p)) {
        broadcastToLocalClients(room, {
          type: 'participant:updated',
          participant: p,
        });
      }
    }

    // Remove remote participants previously hosted by this origin that are no longer present
    for (const [remoteId, entry] of room.remoteParticipants.entries()) {
      if (entry.origin === packet.origin && !incomingIds.has(remoteId)) {
        room.remoteParticipants.delete(remoteId);
        broadcastToLocalClients(room, {
          type: 'participant:left',
          participantId: remoteId,
        });
      }
    }

    // Merge missed chat messages from remote instance
    if (Array.isArray(packet.messages) && packet.messages.length > 0) {
      const existingIds = new Set(room.messages.map((m) => m.id));
      let added = false;
      for (const msg of packet.messages) {
        if (msg?.id && !existingIds.has(msg.id)) {
          existingIds.add(msg.id);
          room.messages.push(msg);
          added = true;
          broadcastToLocalClients(room, {
            type: 'chat:message',
            message: msg,
          });
        }
      }
      if (added) {
        room.messages.sort((a, b) => a.timestamp - b.timestamp);
        if (room.messages.length > MAX_CHAT_HISTORY) {
          room.messages = room.messages.slice(-MAX_CHAT_HISTORY);
        }
      }
    }

    cleanupRoomIfEmpty(room);
    return;
  }

  if (packet.type === 'room:access-updated') {
    const targetRoom = rooms.get(code) || getOrCreateRoom(code);
    if (applyIncomingRoomAccess(targetRoom, packet.roomAccess)) {
      broadcastToLocalClients(targetRoom, {
        type: 'room:access-updated',
        roomAccess: serializeRoomAccess(targetRoom),
      });
    }
    return;
  }

  if (packet.type === 'host:mute') {
    const targetRoom = rooms.get(code);
    if (!targetRoom) return;
    forceMuteLocalParticipants(targetRoom, {
      targetId: packet.targetId,
      byName: packet.byName,
      reason: packet.reason,
    });
    return;
  }

  if (packet.type === 'host:kick') {
    const targetRoom = rooms.get(code);
    if (!targetRoom) return;
    targetRoom.kickedIds.add(packet.targetId);
    const localTarget = targetRoom.clients.get(packet.targetId);
    if (localTarget) {
      sendToClient(localTarget, {
        type: 'host:kicked',
        byName: packet.byName,
        reason: packet.reason,
      });
      targetRoom.clients.delete(packet.targetId);
      broadcastToLocalClients(targetRoom, {
        type: 'participant:left',
        participantId: packet.targetId,
      });
      if (localTarget.ws && localTarget.ws.readyState === WebSocket.OPEN) {
        setTimeout(() => {
          try {
            localTarget.ws?.close(1000, 'Kicked by host');
          } catch {
            // ignore
          }
        }, 120);
      }
    } else if (targetRoom.remoteParticipants.delete(packet.targetId)) {
      broadcastToLocalClients(targetRoom, {
        type: 'participant:left',
        participantId: packet.targetId,
      });
    }
    return;
  }

  const room = rooms.get(code);

  if (packet.type === 'participant:joined') {
    const targetRoom = room || getOrCreateRoom(code);
    if (targetRoom.clients.has(packet.participant.id)) return;
    const prev = targetRoom.remoteParticipants.get(packet.participant.id);
    targetRoom.remoteParticipants.set(packet.participant.id, {
      participant: packet.participant,
      origin: packet.origin,
      lastSeenAt: Date.now(),
    });
    broadcastToLocalClients(targetRoom, {
      type: prev ? 'participant:updated' : 'participant:joined',
      participant: packet.participant,
    });
    return;
  }

  if (!room) return;

  if (packet.type === 'participant:updated') {
    if (room.clients.has(packet.participant.id)) return;
    room.remoteParticipants.set(packet.participant.id, {
      participant: packet.participant,
      origin: packet.origin,
      lastSeenAt: Date.now(),
    });
    broadcastToLocalClients(room, {
      type: 'participant:updated',
      participant: packet.participant,
    });
    return;
  }

  if (packet.type === 'participant:left') {
    if (room.remoteParticipants.delete(packet.participantId)) {
      broadcastToLocalClients(room, {
        type: 'participant:left',
        participantId: packet.participantId,
      });
    }
    cleanupRoomIfEmpty(room);
    return;
  }

  if (packet.type === 'chat:message') {
    if (!room.messages.some((m) => m.id === packet.message.id)) {
      room.messages.push(packet.message);
      if (room.messages.length > MAX_CHAT_HISTORY) {
        room.messages = room.messages.slice(-MAX_CHAT_HISTORY);
      }
      broadcastToLocalClients(room, {
        type: 'chat:message',
        message: packet.message,
      });
    }
    return;
  }

  if (packet.type === 'reaction:event') {
    broadcastToLocalClients(room, {
      type: 'reaction:event',
      reaction: packet.reaction,
    });
    return;
  }

  if (packet.type === 'caption:event') {
    broadcastToLocalClients(room, {
      type: 'caption:event',
      caption: packet.caption,
    });
    return;
  }

  if (packet.type === 'rtc:signal') {
    const target = room.clients.get(packet.targetId);
    if (!target) return;
    if (packet.payload.type === 'webrtc:offer') {
      sendToClient(target, {
        type: 'webrtc:offer',
        fromId: packet.fromId,
        sdp: packet.payload.sdp,
      });
    } else if (packet.payload.type === 'webrtc:answer') {
      sendToClient(target, {
        type: 'webrtc:answer',
        fromId: packet.fromId,
        sdp: packet.payload.sdp,
      });
    } else {
      sendToClient(target, {
        type: 'webrtc:ice-candidate',
        fromId: packet.fromId,
        candidate: packet.payload.candidate,
      });
    }
  }
}

function connectMqttBus() {
  const brokerUrl = MQTT_BROKERS[brokerIndex % MQTT_BROKERS.length];
  let settled = false;

  const client = mqtt.connect(brokerUrl, {
    clientId: `rda-srv-${INSTANCE_ID.slice(0, 12)}-${Math.random().toString(36).slice(2, 6)}`,
    clean: true,
    connectTimeout: 6000,
    reconnectPeriod: 2500,
    keepalive: 30,
  });
  mqttClient = client;

  const fallbackTimer = setTimeout(() => {
    if (!settled && !client.connected) {
      brokerIndex += 1;
      try {
        client.end(true);
      } catch {
        // ignore
      }
      connectMqttBus();
    }
  }, 6500);

  client.on('connect', () => {
    settled = true;
    clearTimeout(fallbackTimer);
    client.subscribe(`${BUS_TOPIC_PREFIX}/+`, { qos: 0 }, () => {
      for (const room of rooms.values()) {
        if (room.clients.size > 0) {
          publishRoomBus(room.roomCode, {
            type: 'presence:request',
            origin: INSTANCE_ID,
            roomCode: room.roomCode,
          });
          broadcastPresenceSync(room);
        }
      }
    });
  });

  client.on('message', (_topic, payload) => {
    try {
      const parsed = JSON.parse(payload.toString('utf8')) as BusPacket;
      handleBusPacket(parsed);
    } catch {
      // ignore malformed packet
    }
  });

  client.on('error', () => {
    // reconnect / fallback timer handles broker rotation
  });
}

function handleClientAction(room: ServerRoom, sender: ConnectedClient, msg: ClientWsMessage) {
  if (msg.type === 'media:update') {
    const p = sender.participant;
    let changed = false;
    const isHost = room.hostId === p.id;

    if (typeof msg.isMuted === 'boolean') {
      if (!room.allowParticipantUnmute && !isHost && msg.isMuted === false) {
        if (!p.isMuted) {
          p.isMuted = true;
          changed = true;
        }
        sendToClient(sender, {
          type: 'host:muted',
          byName: 'Administrador',
          reason: 'locked',
        });
      } else if (p.isMuted !== msg.isMuted) {
        p.isMuted = msg.isMuted;
        changed = true;
      }
    }
    if (typeof msg.isCameraOff === 'boolean' && p.isCameraOff !== msg.isCameraOff) {
      p.isCameraOff = msg.isCameraOff;
      changed = true;
    }
    if (typeof msg.isScreenSharing === 'boolean' && p.isScreenSharing !== msg.isScreenSharing) {
      p.isScreenSharing = msg.isScreenSharing;
      changed = true;
    }
    if (typeof msg.handRaised === 'boolean' && p.handRaised !== msg.handRaised) {
      p.handRaised = msg.handRaised;
      changed = true;
    }
    if (changed) {
      const updated = { ...p };
      broadcastToLocalClients(room, {
        type: 'participant:updated',
        participant: updated,
      });
      publishRoomBus(room.roomCode, {
        type: 'participant:updated',
        origin: INSTANCE_ID,
        roomCode: room.roomCode,
        participant: updated,
      });
    }
    return;
  }

  if (msg.type === 'host:mute-participant') {
    if (!isAuthorizedHost(room, sender.participant.id, msg.hostToken)) {
      sendToClient(sender, {
        type: 'error',
        message: 'Apenas o administrador da sala pode silenciar participantes.',
      });
      return;
    }
    const targetId = sanitizeText(msg.targetId, 64);
    if (!targetId || targetId === sender.participant.id) return;
    forceMuteLocalParticipants(room, {
      targetId,
      byName: sender.participant.name,
      reason: 'single',
    });
    const remoteEntry = room.remoteParticipants.get(targetId);
    if (remoteEntry && !remoteEntry.participant.isMuted) {
      remoteEntry.participant.isMuted = true;
      broadcastToLocalClients(room, {
        type: 'participant:updated',
        participant: { ...remoteEntry.participant },
      });
    }
    publishRoomBus(room.roomCode, {
      type: 'host:mute',
      origin: INSTANCE_ID,
      roomCode: room.roomCode,
      targetId,
      byName: sender.participant.name,
      reason: 'single',
    });
    return;
  }

  if (msg.type === 'host:mute-all') {
    if (!isAuthorizedHost(room, sender.participant.id, msg.hostToken)) {
      sendToClient(sender, {
        type: 'error',
        message: 'Apenas o administrador da sala pode silenciar todos.',
      });
      return;
    }
    forceMuteLocalParticipants(room, {
      byName: sender.participant.name,
      reason: 'all',
    });
    for (const [remoteId, entry] of room.remoteParticipants.entries()) {
      if (remoteId === room.hostId) continue;
      if (!entry.participant.isMuted) {
        entry.participant.isMuted = true;
        broadcastToLocalClients(room, {
          type: 'participant:updated',
          participant: { ...entry.participant },
        });
      }
    }
    publishRoomBus(room.roomCode, {
      type: 'host:mute',
      origin: INSTANCE_ID,
      roomCode: room.roomCode,
      byName: sender.participant.name,
      reason: 'all',
    });
    return;
  }

  if (msg.type === 'host:set-allow-unmute') {
    if (!isAuthorizedHost(room, sender.participant.id, msg.hostToken)) {
      sendToClient(sender, {
        type: 'error',
        message: 'Apenas o administrador pode alterar a permissão de microfone.',
      });
      return;
    }
    const nextAllow = Boolean(msg.allowParticipantUnmute);
    room.allowParticipantUnmute = nextAllow;
    room.accessVersion += 1;
    room.accessUpdatedAt = Date.now();
    const roomAccess = serializeRoomAccess(room);
    broadcastToLocalClients(room, {
      type: 'room:access-updated',
      roomAccess,
    });
    publishRoomBus(room.roomCode, {
      type: 'room:access-updated',
      origin: INSTANCE_ID,
      roomCode: room.roomCode,
      roomAccess,
    });
    if (!nextAllow) {
      forceMuteLocalParticipants(room, {
        byName: sender.participant.name,
        reason: 'locked',
      });
      publishRoomBus(room.roomCode, {
        type: 'host:mute',
        origin: INSTANCE_ID,
        roomCode: room.roomCode,
        byName: sender.participant.name,
        reason: 'locked',
      });
    }
    return;
  }

  if (msg.type === 'host:update-access') {
    if (!isAuthorizedHost(room, sender.participant.id, msg.hostToken)) {
      sendToClient(sender, {
        type: 'error',
        message: 'Apenas o administrador pode alterar o acesso da sala.',
      });
      return;
    }
    const nextMode: RoomAccessMode = msg.accessMode === 'password' ? 'password' : 'open';
    if (nextMode === 'password') {
      if (!isValidSalt(msg.passwordSalt) || !isValidHex64(msg.passwordVerifier)) {
        sendToClient(sender, {
          type: 'error',
          message: 'Informe uma senha válida para restringir a sala.',
        });
        return;
      }
      room.accessMode = 'password';
      room.passwordSalt = msg.passwordSalt;
      room.passwordVerifier = msg.passwordVerifier;
    } else {
      room.accessMode = 'open';
      room.passwordSalt = undefined;
      room.passwordVerifier = undefined;
    }
    room.accessVersion += 1;
    room.accessUpdatedAt = Date.now();
    const roomAccess = serializeRoomAccess(room);
    broadcastToLocalClients(room, {
      type: 'room:access-updated',
      roomAccess,
    });
    publishRoomBus(room.roomCode, {
      type: 'room:access-updated',
      origin: INSTANCE_ID,
      roomCode: room.roomCode,
      roomAccess,
    });
    return;
  }

  if (msg.type === 'host:kick-participant') {
    if (!isAuthorizedHost(room, sender.participant.id, msg.hostToken)) {
      sendToClient(sender, {
        type: 'error',
        message: 'Apenas o administrador pode remover participantes.',
      });
      return;
    }
    const targetId = sanitizeText(msg.targetId, 64);
    if (!targetId || targetId === sender.participant.id) return;
    room.kickedIds.add(targetId);
    const localTarget = room.clients.get(targetId);
    if (localTarget) {
      sendToClient(localTarget, {
        type: 'host:kicked',
        byName: sender.participant.name,
        reason: 'Você foi removido desta sala pelo administrador.',
      });
      room.clients.delete(targetId);
      broadcastToLocalClients(room, {
        type: 'participant:left',
        participantId: targetId,
      });
      if (localTarget.ws && localTarget.ws.readyState === WebSocket.OPEN) {
        setTimeout(() => {
          try {
            localTarget.ws?.close(1000, 'Kicked by host');
          } catch {
            // ignore
          }
        }, 120);
      }
    }
    if (room.remoteParticipants.delete(targetId)) {
      broadcastToLocalClients(room, {
        type: 'participant:left',
        participantId: targetId,
      });
    }
    publishRoomBus(room.roomCode, {
      type: 'host:kick',
      origin: INSTANCE_ID,
      roomCode: room.roomCode,
      targetId,
      byName: sender.participant.name,
      reason: 'Você foi removido desta sala pelo administrador.',
    });
    return;
  }

  if (msg.type === 'chat:send') {
    const text = sanitizeText(msg.text, 1000);
    if (!text) return;
    const msgId = sanitizeText(msg.id, 64) || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    if (room.messages.some((m) => m.id === msgId)) return;

    const chatMessage: ChatMessage = {
      id: msgId,
      senderId: sender.participant.id,
      senderName: sender.participant.name,
      text,
      timestamp: Date.now(),
    };
    room.messages.push(chatMessage);
    if (room.messages.length > MAX_CHAT_HISTORY) {
      room.messages = room.messages.slice(-MAX_CHAT_HISTORY);
    }

    broadcastToLocalClients(room, {
      type: 'chat:message',
      message: chatMessage,
    });
    publishRoomBus(room.roomCode, {
      type: 'chat:message',
      origin: INSTANCE_ID,
      roomCode: room.roomCode,
      message: chatMessage,
    });
    return;
  }

  if (msg.type === 'reaction:send') {
    const emoji = sanitizeText(msg.emoji, 12);
    if (!emoji) return;
    const reactionId = sanitizeText(msg.id, 64) || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const reaction: ReactionEvent = {
      id: reactionId,
      senderId: sender.participant.id,
      senderName: sender.participant.name,
      emoji,
      timestamp: Date.now(),
    };
    broadcastToLocalClients(room, {
      type: 'reaction:event',
      reaction,
    });
    publishRoomBus(room.roomCode, {
      type: 'reaction:event',
      origin: INSTANCE_ID,
      roomCode: room.roomCode,
      reaction,
    });
    return;
  }

  if (msg.type === 'caption:send') {
    const text = sanitizeText(msg.text, 300);
    if (!text) return;
    const captionId = sanitizeText(msg.id, 64) || `${sender.participant.id}-${Date.now()}`;
    const caption: CaptionEvent = {
      id: captionId,
      senderId: sender.participant.id,
      senderName: sender.participant.name,
      text,
      isFinal: Boolean(msg.isFinal),
      timestamp: Date.now(),
    };
    broadcastToLocalClients(room, {
      type: 'caption:event',
      caption,
    });
    publishRoomBus(room.roomCode, {
      type: 'caption:event',
      origin: INSTANCE_ID,
      roomCode: room.roomCode,
      caption,
    });
    return;
  }

  if (
    msg.type === 'webrtc:offer' ||
    msg.type === 'webrtc:answer' ||
    msg.type === 'webrtc:ice-candidate'
  ) {
    const target = room.clients.get(msg.targetId);
    if (target) {
      if (msg.type === 'webrtc:offer') {
        sendToClient(target, {
          type: 'webrtc:offer',
          fromId: sender.participant.id,
          sdp: msg.sdp,
        });
      } else if (msg.type === 'webrtc:answer') {
        sendToClient(target, {
          type: 'webrtc:answer',
          fromId: sender.participant.id,
          sdp: msg.sdp,
        });
      } else {
        sendToClient(target, {
          type: 'webrtc:ice-candidate',
          fromId: sender.participant.id,
          candidate: msg.candidate,
        });
      }
      return;
    }

    // Target participant is on another server instance -> relay via MQTT bus
    if (msg.type === 'webrtc:offer') {
      publishRoomBus(room.roomCode, {
        type: 'rtc:signal',
        origin: INSTANCE_ID,
        roomCode: room.roomCode,
        fromId: sender.participant.id,
        targetId: msg.targetId,
        payload: { type: 'webrtc:offer', sdp: msg.sdp },
      });
    } else if (msg.type === 'webrtc:answer') {
      publishRoomBus(room.roomCode, {
        type: 'rtc:signal',
        origin: INSTANCE_ID,
        roomCode: room.roomCode,
        fromId: sender.participant.id,
        targetId: msg.targetId,
        payload: { type: 'webrtc:answer', sdp: msg.sdp },
      });
    } else {
      publishRoomBus(room.roomCode, {
        type: 'rtc:signal',
        origin: INSTANCE_ID,
        roomCode: room.roomCode,
        fromId: sender.participant.id,
        targetId: msg.targetId,
        payload: { type: 'webrtc:ice-candidate', candidate: msg.candidate },
      });
    }
  }
}

async function startServer() {
  connectMqttBus();

  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      activeRooms: rooms.size,
      busConnected: Boolean(mqttClient?.connected),
    });
  });

  app.post('/api/rooms', (req, res) => {
    const body = (req.body || {}) as {
      creatorId?: string;
      hostTokenHash?: string;
      accessMode?: RoomAccessMode;
      passwordSalt?: string;
      passwordVerifier?: string;
    };
    let code = generateRoomCode();
    while (rooms.has(code)) {
      code = generateRoomCode();
    }
    const room = getOrCreateRoom(code);
    const creatorId = sanitizeText(body.creatorId, 64);
    if (creatorId) {
      room.hostId = creatorId;
    }
    if (isValidHex64(body.hostTokenHash)) {
      room.hostTokenHash = body.hostTokenHash;
    }
    if (
      body.accessMode === 'password' &&
      isValidSalt(body.passwordSalt) &&
      isValidHex64(body.passwordVerifier)
    ) {
      room.accessMode = 'password';
      room.passwordSalt = body.passwordSalt;
      room.passwordVerifier = body.passwordVerifier;
      room.accessVersion += 1;
      room.accessUpdatedAt = Date.now();
    }
    res.status(201).json({
      roomCode: code,
      roomAccess: serializeRoomAccess(room),
    });
  });

  app.get('/api/rooms/:code', (req, res) => {
    const code = normalizeRoomCode(req.params.code || '');
    if (!ROOM_CODE_REGEX.test(code)) {
      res.status(400).json({ error: 'Código de sala inválido.' });
      return;
    }
    const room = rooms.get(code);
    if (!room) {
      publishRoomBus(code, {
        type: 'presence:request',
        origin: INSTANCE_ID,
        roomCode: code,
      });
      res.json({
        roomCode: code,
        exists: false,
        participantCount: 0,
        participants: [],
        hostId: null,
        accessMode: 'open',
        allowParticipantUnmute: true,
        version: 0,
      });
      return;
    }
    pruneStaleClients(room);
    if (room.remoteParticipants.size === 0) {
      publishRoomBus(code, {
        type: 'presence:request',
        origin: INSTANCE_ID,
        roomCode: code,
      });
    }
    const participants = getAllRoomParticipants(room).map((p) => ({
      id: p.id,
      name: p.name,
      avatarColor: p.avatarColor,
    }));
    res.json({
      roomCode: code,
      exists: participants.length > 0 || Boolean(room.hostId) || room.accessMode === 'password',
      participantCount: participants.length,
      participants,
      hostId: room.hostId,
      hostTokenHash: room.hostTokenHash || undefined,
      accessMode: room.accessMode,
      allowParticipantUnmute: room.allowParticipantUnmute,
      passwordSalt: room.accessMode === 'password' ? room.passwordSalt : undefined,
      passwordVerifier: room.accessMode === 'password' ? room.passwordVerifier : undefined,
      version: room.accessVersion,
    });
  });

  app.post('/api/rooms/:code/access', (req, res) => {
    const code = normalizeRoomCode(req.params.code || '');
    if (!ROOM_CODE_REGEX.test(code)) {
      res.status(400).json({ error: 'Código de sala inválido.' });
      return;
    }
    const body = (req.body || {}) as {
      participantId?: string;
      hostToken?: string;
      hostTokenHash?: string;
      accessMode?: RoomAccessMode;
      allowParticipantUnmute?: boolean;
      passwordSalt?: string;
      passwordVerifier?: string;
    };

    const participantId = sanitizeText(body.participantId, 64);
    if (!participantId) {
      res.status(400).json({ error: 'Identificador inválido.' });
      return;
    }

    const room = getOrCreateRoom(code);
    if (!room.hostId) {
      const otherParticipants = getAllRoomParticipants(room).filter((p) => p.id !== participantId);
      if (otherParticipants.length > 0) {
        res.status(403).json({ error: 'Apenas o administrador da sala pode alterar essas configurações.' });
        return;
      }
      room.hostId = participantId;
      if (isValidHex64(body.hostTokenHash)) {
        room.hostTokenHash = body.hostTokenHash;
      } else if (body.hostToken) {
        room.hostTokenHash = sha256HexServer(body.hostToken);
      }
    } else if (!isAuthorizedHost(room, participantId, body.hostToken)) {
      res.status(403).json({ error: 'Apenas o administrador da sala pode alterar essas configurações.' });
      return;
    }

    if (typeof body.allowParticipantUnmute === 'boolean') {
      room.allowParticipantUnmute = body.allowParticipantUnmute;
    }

    if (body.accessMode === 'password') {
      if (!isValidSalt(body.passwordSalt) || !isValidHex64(body.passwordVerifier)) {
        res.status(400).json({ error: 'Informe uma senha válida.' });
        return;
      }
      room.accessMode = 'password';
      room.passwordSalt = body.passwordSalt;
      room.passwordVerifier = body.passwordVerifier;
    } else if (body.accessMode === 'open') {
      room.accessMode = 'open';
      room.passwordSalt = undefined;
      room.passwordVerifier = undefined;
    }

    room.accessVersion += 1;
    room.accessUpdatedAt = Date.now();
    const roomAccess = serializeRoomAccess(room);

    broadcastToLocalClients(room, {
      type: 'room:access-updated',
      roomAccess,
    });
    publishRoomBus(code, {
      type: 'room:access-updated',
      origin: INSTANCE_ID,
      roomCode: code,
      roomAccess,
    });

    res.json({ ok: true, roomAccess });
  });

  app.post('/api/rooms/:code/verify', (req, res) => {
    const code = normalizeRoomCode(req.params.code || '');
    if (!ROOM_CODE_REGEX.test(code)) {
      res.status(400).json({ error: 'Código de sala inválido.' });
      return;
    }
    const body = (req.body || {}) as {
      participantId?: string;
      passwordProof?: string;
      hostToken?: string;
    };
    const participantId = sanitizeText(body.participantId, 64);
    const room = rooms.get(code);
    if (!room) {
      res.json({
        allowed: true,
        roomAccess: {
          hostId: null,
          accessMode: 'open',
          allowParticipantUnmute: true,
          version: 0,
          updatedAt: Date.now(),
        } satisfies RoomAccessState,
      });
      return;
    }
    const check = canParticipantEnterRoom(room, participantId, {
      passwordProof: body.passwordProof,
      hostToken: body.hostToken,
    });
    res.json({
      allowed: check.allowed,
      reason: check.reason,
      message: check.message,
      roomAccess: serializeRoomAccess(room),
    });
  });

  // HTTP fallback & hybrid sync endpoint so rooms work even when WebSocket upgrade is blocked
  app.post('/api/rooms/:code/sync', (req, res) => {
    const code = normalizeRoomCode(req.params.code || '');
    if (!ROOM_CODE_REGEX.test(code)) {
      res.status(400).json({ error: 'Código de sala inválido.' });
      return;
    }

    const body = req.body as {
      participant?: {
        id: string;
        name: string;
        isMuted: boolean;
        isCameraOff: boolean;
        isScreenSharing: boolean;
        handRaised: boolean;
        avatarColor: string;
      };
      passwordProof?: string;
      hostToken?: string;
      isCreator?: boolean;
      initialAccessMode?: RoomAccessMode;
      initialPasswordSalt?: string;
      initialPasswordVerifier?: string;
      events?: ClientWsMessage[];
    };

    const participantId = sanitizeText(body.participant?.id, 64);
    if (!participantId) {
      res.status(400).json({ error: 'Identificador de participante inválido.' });
      return;
    }

    const room = getOrCreateRoom(code);
    pruneStaleClients(room);

    let client = room.clients.get(participantId);
    const now = Date.now();

    if (!client) {
      if (body.isCreator && (!room.hostId || (!room.hostTokenHash && Boolean(body.hostToken)))) {
        room.hostId = participantId;
        if (body.hostToken) {
          room.hostTokenHash = sha256HexServer(body.hostToken);
        }
        if (
          body.initialAccessMode === 'password' &&
          isValidSalt(body.initialPasswordSalt) &&
          isValidHex64(body.initialPasswordVerifier)
        ) {
          room.accessMode = 'password';
          room.passwordSalt = body.initialPasswordSalt;
          room.passwordVerifier = body.initialPasswordVerifier;
        }
        room.accessVersion += 1;
        room.accessUpdatedAt = now;
        const nextAccess = serializeRoomAccess(room);
        broadcastToLocalClients(room, {
          type: 'room:access-updated',
          roomAccess: nextAccess,
        });
        publishRoomBus(code, {
          type: 'room:access-updated',
          origin: INSTANCE_ID,
          roomCode: code,
          roomAccess: nextAccess,
        });
      }

      const accessCheck = canParticipantEnterRoom(room, participantId, {
        passwordProof: body.passwordProof,
        hostToken: body.hostToken,
      });
      if (!accessCheck.allowed) {
        res.status(403).json({
          denied: true,
          reason: accessCheck.reason,
          message: accessCheck.message,
          roomAccess: serializeRoomAccess(room),
        });
        return;
      }

      const forceMutedByRoom = !room.allowParticipantUnmute && room.hostId !== participantId;
      room.remoteParticipants.delete(participantId);
      const participant: Participant = {
        id: participantId,
        name: sanitizeText(body.participant?.name, 48) || 'Convidado',
        isMuted: forceMutedByRoom ? true : Boolean(body.participant?.isMuted),
        isCameraOff: Boolean(body.participant?.isCameraOff),
        isScreenSharing: Boolean(body.participant?.isScreenSharing),
        handRaised: Boolean(body.participant?.handRaised),
        joinedAt: now,
        avatarColor: sanitizeText(body.participant?.avatarColor, 32) || '#2563EB',
      };
      client = {
        ws: null,
        participant,
        roomCode: code,
        transport: 'http',
        lastSeenAt: now,
        pendingEvents: [],
      };
      room.clients.set(participantId, client);
      broadcastToLocalClients(
        room,
        {
          type: 'participant:joined',
          participant,
        },
        participantId,
      );
      publishRoomBus(code, {
        type: 'participant:joined',
        origin: INSTANCE_ID,
        roomCode: code,
        participant,
      });
      publishRoomBus(code, {
        type: 'presence:request',
        origin: INSTANCE_ID,
        roomCode: code,
      });
    } else {
      client.lastSeenAt = now;
      if (body.isCreator && (!room.hostId || (!room.hostTokenHash && Boolean(body.hostToken)))) {
        room.hostId = participantId;
        if (body.hostToken) {
          room.hostTokenHash = sha256HexServer(body.hostToken);
        }
        room.accessVersion += 1;
        room.accessUpdatedAt = now;
        const nextAccess = serializeRoomAccess(room);
        broadcastToLocalClients(room, {
          type: 'room:access-updated',
          roomAccess: nextAccess,
        });
        publishRoomBus(code, {
          type: 'room:access-updated',
          origin: INSTANCE_ID,
          roomCode: code,
          roomAccess: nextAccess,
        });
      }
      if (client.transport === 'http' && body.participant) {
        const p = client.participant;
        const isHost = room.hostId === participantId;
        const nextMuted =
          !room.allowParticipantUnmute && !isHost ? true : Boolean(body.participant.isMuted);
        const nextCam = Boolean(body.participant.isCameraOff);
        const nextScreen = Boolean(body.participant.isScreenSharing);
        const nextHand = Boolean(body.participant.handRaised);
        if (
          p.isMuted !== nextMuted ||
          p.isCameraOff !== nextCam ||
          p.isScreenSharing !== nextScreen ||
          p.handRaised !== nextHand
        ) {
          p.isMuted = nextMuted;
          p.isCameraOff = nextCam;
          p.isScreenSharing = nextScreen;
          p.handRaised = nextHand;
          const updated = { ...p };
          broadcastToLocalClients(room, {
            type: 'participant:updated',
            participant: updated,
          });
          publishRoomBus(code, {
            type: 'participant:updated',
            origin: INSTANCE_ID,
            roomCode: code,
            participant: updated,
          });
        }
      }
    }

    if (Array.isArray(body.events)) {
      for (const evt of body.events) {
        handleClientAction(room, client, evt);
      }
    }

    const queuedEvents = client.pendingEvents.splice(0, client.pendingEvents.length);
    const participants = getAllRoomParticipants(room);

    res.json({
      roomCode: code,
      participants,
      messages: room.messages,
      roomAccess: serializeRoomAccess(room),
      events: queuedEvents,
    });
  });

  app.post('/api/rooms/:code/leave', (req, res) => {
    const code = normalizeRoomCode(req.params.code || '');
    const body = req.body as { participantId?: string };
    const participantId = sanitizeText(body?.participantId, 64);
    const room = rooms.get(code);
    if (room && participantId && room.clients.has(participantId)) {
      const c = room.clients.get(participantId)!;
      if (!c.ws || c.ws.readyState !== WebSocket.OPEN) {
        room.clients.delete(participantId);
        broadcastToLocalClients(room, {
          type: 'participant:left',
          participantId,
        });
        publishRoomBus(code, {
          type: 'participant:left',
          origin: INSTANCE_ID,
          roomCode: code,
          participantId,
        });
        cleanupRoomIfEmpty(room);
      }
    }
    res.json({ ok: true });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  // Keep WebSocket connections alive, prune stale clients, and sync cross-instance room presence every 5s
  const presenceInterval = setInterval(() => {
    for (const room of rooms.values()) {
      pruneStaleClients(room);
      if (room.clients.size > 0) {
        broadcastPresenceSync(room);
      }
    }
  }, 5000);

  const heartbeatInterval = setInterval(() => {
    for (const clientWs of wss.clients) {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.ping();
      }
    }
  }, 15000);

  wss.on('close', () => {
    clearInterval(presenceInterval);
    clearInterval(heartbeatInterval);
  });

  wss.on('connection', (ws) => {
    let activeClient: ConnectedClient | null = null;

    const cleanupCurrentClient = () => {
      if (!activeClient) return;
      const { roomCode, participant } = activeClient;
      const room = rooms.get(roomCode);
      if (room) {
        const existing = room.clients.get(participant.id);
        if (existing && existing.ws === ws) {
          room.clients.delete(participant.id);
          broadcastToLocalClients(room, {
            type: 'participant:left',
            participantId: participant.id,
          });
          publishRoomBus(roomCode, {
            type: 'participant:left',
            origin: INSTANCE_ID,
            roomCode,
            participantId: participant.id,
          });
          cleanupRoomIfEmpty(room);
        }
      }
      activeClient = null;
    };

    ws.on('message', (rawData) => {
      let msg: ClientWsMessage;
      try {
        msg = JSON.parse(rawData.toString()) as ClientWsMessage;
      } catch {
        ws.send(JSON.stringify({ type: 'error', message: 'Mensagem inválida.' } satisfies ServerWsMessage));
        return;
      }

      if (msg.type === 'ping') {
        if (activeClient) activeClient.lastSeenAt = Date.now();
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'pong' } satisfies ServerWsMessage));
        }
        return;
      }

      if (msg.type === 'join') {
        cleanupCurrentClient();
        const code = normalizeRoomCode(msg.roomCode || '');
        if (!ROOM_CODE_REGEX.test(code)) {
          ws.send(JSON.stringify({ type: 'error', message: 'Código de sala inválido.' } satisfies ServerWsMessage));
          return;
        }
        const participantId = sanitizeText(msg.participant?.id, 64);
        const participantName = sanitizeText(msg.participant?.name, 48) || 'Convidado';
        const avatarColor = sanitizeText(msg.participant?.avatarColor, 32) || '#2563EB';
        if (!participantId) {
          ws.send(JSON.stringify({ type: 'error', message: 'Identificador de participante inválido.' } satisfies ServerWsMessage));
          return;
        }

        const room = getOrCreateRoom(code);
        if (msg.isCreator && (!room.hostId || (!room.hostTokenHash && Boolean(msg.hostToken)))) {
          room.hostId = participantId;
          if (msg.hostToken) {
            room.hostTokenHash = sha256HexServer(msg.hostToken);
          }
          if (
            msg.initialAccessMode === 'password' &&
            isValidSalt(msg.initialPasswordSalt) &&
            isValidHex64(msg.initialPasswordVerifier)
          ) {
            room.accessMode = 'password';
            room.passwordSalt = msg.initialPasswordSalt;
            room.passwordVerifier = msg.initialPasswordVerifier;
          }
          room.accessVersion += 1;
          room.accessUpdatedAt = Date.now();
          const nextAccess = serializeRoomAccess(room);
          broadcastToLocalClients(room, {
            type: 'room:access-updated',
            roomAccess: nextAccess,
          });
          publishRoomBus(code, {
            type: 'room:access-updated',
            origin: INSTANCE_ID,
            roomCode: code,
            roomAccess: nextAccess,
          });
        }

        const accessCheck = canParticipantEnterRoom(room, participantId, {
          passwordProof: msg.passwordProof,
          hostToken: msg.hostToken,
        });
        if (!accessCheck.allowed) {
          ws.send(
            JSON.stringify({
              type: 'join:denied',
              reason: accessCheck.reason || 'wrong_password',
              message: accessCheck.message || 'Acesso negado à sala.',
            } satisfies ServerWsMessage),
          );
          return;
        }

        room.remoteParticipants.delete(participantId);
        const previous = room.clients.get(participantId);
        const wasHttpFallback = Boolean(previous && previous.transport === 'http');

        if (previous && previous.ws && previous.ws !== ws) {
          try {
            previous.ws.close(1000, 'Reconnected');
          } catch {
            // ignore
          }
        }

        const forceMutedByRoom = !room.allowParticipantUnmute && room.hostId !== participantId;
        const participant: Participant = {
          id: participantId,
          name: participantName,
          isMuted: forceMutedByRoom ? true : Boolean(msg.participant.isMuted),
          isCameraOff: Boolean(msg.participant.isCameraOff),
          isScreenSharing: Boolean(msg.participant.isScreenSharing),
          handRaised: Boolean(msg.participant.handRaised),
          joinedAt: previous ? previous.participant.joinedAt : Date.now(),
          avatarColor,
        };

        activeClient = {
          ws,
          participant,
          roomCode: code,
          transport: 'ws',
          lastSeenAt: Date.now(),
          pendingEvents: [],
        };
        room.clients.set(participantId, activeClient);

        const allParticipants = getAllRoomParticipants(room);
        sendToClient(activeClient, {
          type: 'room:state',
          roomCode: code,
          participants: allParticipants,
          messages: room.messages,
          roomAccess: serializeRoomAccess(room),
        });
        if (forceMutedByRoom) {
          sendToClient(activeClient, {
            type: 'host:muted',
            byName: 'Administrador',
            reason: 'locked',
          });
        }

        // Flush any events queued while transitioning from HTTP sync
        if (previous && previous.pendingEvents.length > 0) {
          for (const evt of previous.pendingEvents) {
            sendToClient(activeClient, evt);
          }
        }

        if (!wasHttpFallback) {
          broadcastToLocalClients(
            room,
            {
              type: 'participant:joined',
              participant,
            },
            participantId,
          );
          publishRoomBus(code, {
            type: 'participant:joined',
            origin: INSTANCE_ID,
            roomCode: code,
            participant,
          });
        } else {
          broadcastToLocalClients(
            room,
            {
              type: 'participant:updated',
              participant,
            },
            participantId,
          );
          publishRoomBus(code, {
            type: 'participant:updated',
            origin: INSTANCE_ID,
            roomCode: code,
            participant,
          });
        }

        // Ask any other server instances in this room to reply immediately with their participants
        publishRoomBus(code, {
          type: 'presence:request',
          origin: INSTANCE_ID,
          roomCode: code,
        });
        return;
      }

      if (!activeClient) {
        ws.send(JSON.stringify({ type: 'error', message: 'Você precisa entrar em uma sala primeiro.' } satisfies ServerWsMessage));
        return;
      }

      activeClient.lastSeenAt = Date.now();
      const room = rooms.get(activeClient.roomCode);
      if (!room) return;

      handleClientAction(room, activeClient, msg);
    });

    ws.on('close', () => {
      cleanupCurrentClient();
    });

    ws.on('error', () => {
      cleanupCurrentClient();
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*path}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Rede de Discipulos server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
