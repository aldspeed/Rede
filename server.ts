import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import type {
  Participant,
  ChatMessage,
  ClientWsMessage,
  ServerWsMessage,
} from './src/types/meeting.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const MAX_CHAT_HISTORY = 200;
const HTTP_CLIENT_TTL_MS = 15000;
const ROOM_CODE_REGEX = /^[a-z0-9-]{3,36}$/;

interface ConnectedClient {
  ws: WebSocket | null;
  participant: Participant;
  roomCode: string;
  transport: 'ws' | 'http';
  lastSeenAt: number;
  pendingEvents: ServerWsMessage[];
}

interface ServerRoom {
  roomCode: string;
  clients: Map<string, ConnectedClient>;
  messages: ChatMessage[];
  createdAt: number;
}

const rooms = new Map<string, ServerRoom>();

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

function broadcastToRoom(
  room: ServerRoom,
  payload: ServerWsMessage,
  excludeParticipantId?: string,
) {
  for (const [id, client] of room.clients.entries()) {
    if (excludeParticipantId && id === excludeParticipantId) continue;
    sendToClient(client, payload);
  }
}

function getOrCreateRoom(roomCode: string): ServerRoom {
  let room = rooms.get(roomCode);
  if (!room) {
    room = {
      roomCode,
      clients: new Map(),
      messages: [],
      createdAt: Date.now(),
    };
    rooms.set(roomCode, room);
  }
  return room;
}

function pruneStaleHttpClients(room: ServerRoom) {
  const now = Date.now();
  for (const [id, client] of room.clients.entries()) {
    if (client.transport === 'http' && now - client.lastSeenAt > HTTP_CLIENT_TTL_MS) {
      room.clients.delete(id);
      broadcastToRoom(room, {
        type: 'participant:left',
        participantId: id,
      });
    }
  }
  if (room.clients.size === 0) {
    rooms.delete(room.roomCode);
  }
}

function handleClientAction(room: ServerRoom, sender: ConnectedClient, msg: ClientWsMessage) {
  if (msg.type === 'media:update') {
    const p = sender.participant;
    let changed = false;
    if (typeof msg.isMuted === 'boolean' && p.isMuted !== msg.isMuted) {
      p.isMuted = msg.isMuted;
      changed = true;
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
      broadcastToRoom(room, {
        type: 'participant:updated',
        participant: { ...p },
      });
    }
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

    broadcastToRoom(room, {
      type: 'chat:message',
      message: chatMessage,
    });
    return;
  }

  if (msg.type === 'reaction:send') {
    const emoji = sanitizeText(msg.emoji, 12);
    if (!emoji) return;
    const reactionId = sanitizeText(msg.id, 64) || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    broadcastToRoom(room, {
      type: 'reaction:event',
      reaction: {
        id: reactionId,
        senderId: sender.participant.id,
        senderName: sender.participant.name,
        emoji,
        timestamp: Date.now(),
      },
    });
    return;
  }

  if (msg.type === 'caption:send') {
    const text = sanitizeText(msg.text, 300);
    if (!text) return;
    const captionId = sanitizeText(msg.id, 64) || `${sender.participant.id}-${Date.now()}`;
    broadcastToRoom(room, {
      type: 'caption:event',
      caption: {
        id: captionId,
        senderId: sender.participant.id,
        senderName: sender.participant.name,
        text,
        isFinal: Boolean(msg.isFinal),
        timestamp: Date.now(),
      },
    });
    return;
  }

  if (
    msg.type === 'webrtc:offer' ||
    msg.type === 'webrtc:answer' ||
    msg.type === 'webrtc:ice-candidate'
  ) {
    const target = room.clients.get(msg.targetId);
    if (!target) return;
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
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', activeRooms: rooms.size });
  });

  app.post('/api/rooms', (_req, res) => {
    let code = generateRoomCode();
    while (rooms.has(code)) {
      code = generateRoomCode();
    }
    getOrCreateRoom(code);
    res.status(201).json({ roomCode: code });
  });

  app.get('/api/rooms/:code', (req, res) => {
    const code = normalizeRoomCode(req.params.code || '');
    if (!ROOM_CODE_REGEX.test(code)) {
      res.status(400).json({ error: 'Código de sala inválido.' });
      return;
    }
    const room = rooms.get(code);
    if (!room) {
      res.json({
        roomCode: code,
        exists: false,
        participantCount: 0,
        participants: [],
      });
      return;
    }
    pruneStaleHttpClients(room);
    const participants = Array.from(room.clients.values()).map((c) => ({
      id: c.participant.id,
      name: c.participant.name,
      avatarColor: c.participant.avatarColor,
    }));
    res.json({
      roomCode: code,
      exists: true,
      participantCount: participants.length,
      participants,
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
      events?: ClientWsMessage[];
    };

    const participantId = sanitizeText(body.participant?.id, 64);
    if (!participantId) {
      res.status(400).json({ error: 'Identificador de participante inválido.' });
      return;
    }

    const room = getOrCreateRoom(code);
    pruneStaleHttpClients(room);

    let client = room.clients.get(participantId);
    const now = Date.now();

    if (!client) {
      const participant: Participant = {
        id: participantId,
        name: sanitizeText(body.participant?.name, 48) || 'Convidado',
        isMuted: Boolean(body.participant?.isMuted),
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
      broadcastToRoom(
        room,
        {
          type: 'participant:joined',
          participant,
        },
        participantId,
      );
    } else {
      client.lastSeenAt = now;
      if (client.transport === 'http' && body.participant) {
        const p = client.participant;
        const nextMuted = Boolean(body.participant.isMuted);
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
          broadcastToRoom(room, {
            type: 'participant:updated',
            participant: { ...p },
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
    const participants = Array.from(room.clients.values()).map((c) => c.participant);

    res.json({
      roomCode: code,
      participants,
      messages: room.messages,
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
        broadcastToRoom(room, {
          type: 'participant:left',
          participantId,
        });
        if (room.clients.size === 0) {
          rooms.delete(code);
        }
      }
    }
    res.json({ ok: true });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  // Keep WebSocket connections alive through reverse proxies and prune dead clients
  const heartbeatInterval = setInterval(() => {
    for (const clientWs of wss.clients) {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.ping();
      }
    }
    for (const room of rooms.values()) {
      pruneStaleHttpClients(room);
    }
  }, 15000);

  wss.on('close', () => {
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
          broadcastToRoom(room, {
            type: 'participant:left',
            participantId: participant.id,
          });
          if (room.clients.size === 0) {
            rooms.delete(roomCode);
          }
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
        const previous = room.clients.get(participantId);
        const wasHttpFallback = Boolean(previous && previous.transport === 'http');

        if (previous && previous.ws && previous.ws !== ws) {
          try {
            previous.ws.close(1000, 'Reconnected');
          } catch {
            // ignore
          }
        }

        const participant: Participant = {
          id: participantId,
          name: participantName,
          isMuted: Boolean(msg.participant.isMuted),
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

        const allParticipants = Array.from(room.clients.values()).map((c) => c.participant);
        sendToClient(activeClient, {
          type: 'room:state',
          roomCode: code,
          participants: allParticipants,
          messages: room.messages,
        });

        // Flush any events queued while transitioning from HTTP sync
        if (previous && previous.pendingEvents.length > 0) {
          for (const evt of previous.pendingEvents) {
            sendToClient(activeClient, evt);
          }
        }

        if (!wasHttpFallback) {
          broadcastToRoom(
            room,
            {
              type: 'participant:joined',
              participant,
            },
            participantId,
          );
        } else {
          broadcastToRoom(
            room,
            {
              type: 'participant:updated',
              participant,
            },
            participantId,
          );
        }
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
