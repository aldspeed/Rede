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
const ROOM_CODE_REGEX = /^[a-z0-9-]{3,36}$/;

interface ConnectedClient {
  ws: WebSocket;
  participant: Participant;
  roomCode: string;
}

interface ServerRoom {
  roomCode: string;
  clients: Map<string, ConnectedClient>;
  messages: ChatMessage[];
  createdAt: number;
}

const rooms = new Map<string, ServerRoom>();

function normalizeRoomCode(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 36);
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

function sendJson(ws: WebSocket, payload: ServerWsMessage) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastToRoom(
  room: ServerRoom,
  payload: ServerWsMessage,
  excludeParticipantId?: string,
) {
  const serialized = JSON.stringify(payload);
  for (const [id, client] of room.clients.entries()) {
    if (excludeParticipantId && id === excludeParticipantId) continue;
    if (client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(serialized);
    }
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

async function startServer() {
  const app = express();
  app.use(express.json());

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

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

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
        sendJson(ws, { type: 'error', message: 'Mensagem inválida.' });
        return;
      }

      if (msg.type === 'ping') {
        sendJson(ws, { type: 'pong' });
        return;
      }

      if (msg.type === 'join') {
        cleanupCurrentClient();
        const code = normalizeRoomCode(msg.roomCode || '');
        if (!ROOM_CODE_REGEX.test(code)) {
          sendJson(ws, { type: 'error', message: 'Código de sala inválido.' });
          return;
        }
        const participantId = sanitizeText(msg.participant?.id, 64);
        const participantName = sanitizeText(msg.participant?.name, 48) || 'Convidado';
        const avatarColor = sanitizeText(msg.participant?.avatarColor, 32) || '#2563EB';
        if (!participantId) {
          sendJson(ws, { type: 'error', message: 'Identificador de participante inválido.' });
          return;
        }

        const room = getOrCreateRoom(code);

        // If the same participant ID reconnects, close old socket cleanly
        const previous = room.clients.get(participantId);
        if (previous && previous.ws !== ws) {
          try {
            previous.ws.close(1000, 'Reconnected');
          } catch {
            // ignore
          }
          room.clients.delete(participantId);
        }

        const participant: Participant = {
          id: participantId,
          name: participantName,
          isMuted: Boolean(msg.participant.isMuted),
          isCameraOff: Boolean(msg.participant.isCameraOff),
          isScreenSharing: Boolean(msg.participant.isScreenSharing),
          handRaised: Boolean(msg.participant.handRaised),
          joinedAt: Date.now(),
          avatarColor,
        };

        activeClient = { ws, participant, roomCode: code };
        room.clients.set(participantId, activeClient);

        const allParticipants = Array.from(room.clients.values()).map((c) => c.participant);
        sendJson(ws, {
          type: 'room:state',
          roomCode: code,
          participants: allParticipants,
          messages: room.messages,
        });

        broadcastToRoom(
          room,
          {
            type: 'participant:joined',
            participant,
          },
          participantId,
        );
        return;
      }

      if (!activeClient) {
        sendJson(ws, { type: 'error', message: 'Você precisa entrar em uma sala primeiro.' });
        return;
      }

      const room = rooms.get(activeClient.roomCode);
      if (!room) return;

      if (msg.type === 'media:update') {
        const p = activeClient.participant;
        if (typeof msg.isMuted === 'boolean') p.isMuted = msg.isMuted;
        if (typeof msg.isCameraOff === 'boolean') p.isCameraOff = msg.isCameraOff;
        if (typeof msg.isScreenSharing === 'boolean') p.isScreenSharing = msg.isScreenSharing;
        if (typeof msg.handRaised === 'boolean') p.handRaised = msg.handRaised;

        broadcastToRoom(room, {
          type: 'participant:updated',
          participant: { ...p },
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
          senderId: activeClient.participant.id,
          senderName: activeClient.participant.name,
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
        broadcastToRoom(room, {
          type: 'reaction:event',
          reaction: {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            senderId: activeClient.participant.id,
            senderName: activeClient.participant.name,
            emoji,
            timestamp: Date.now(),
          },
        });
        return;
      }

      if (msg.type === 'caption:send') {
        const text = sanitizeText(msg.text, 300);
        if (!text) return;
        broadcastToRoom(room, {
          type: 'caption:event',
          caption: {
            id: `${activeClient.participant.id}-${Date.now()}`,
            senderId: activeClient.participant.id,
            senderName: activeClient.participant.name,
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
          sendJson(target.ws, {
            type: 'webrtc:offer',
            fromId: activeClient.participant.id,
            sdp: msg.sdp,
          });
        } else if (msg.type === 'webrtc:answer') {
          sendJson(target.ws, {
            type: 'webrtc:answer',
            fromId: activeClient.participant.id,
            sdp: msg.sdp,
          });
        } else {
          sendJson(target.ws, {
            type: 'webrtc:ice-candidate',
            fromId: activeClient.participant.id,
            candidate: msg.candidate,
          });
        }
      }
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
