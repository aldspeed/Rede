export interface Participant {
  id: string;
  name: string;
  isMuted: boolean;
  isCameraOff: boolean;
  isScreenSharing: boolean;
  handRaised: boolean;
  joinedAt: number;
  avatarColor: string;
}

export interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  timestamp: number;
}

export interface ReactionEvent {
  id: string;
  senderId: string;
  senderName: string;
  emoji: string;
  timestamp: number;
}

export interface CaptionEvent {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  isFinal: boolean;
  timestamp: number;
}

export type RoomAccessMode = 'open' | 'password';

export interface RoomAccessState {
  hostId: string | null;
  hostTokenHash?: string;
  accessMode: RoomAccessMode;
  allowParticipantUnmute: boolean;
  passwordSalt?: string;
  passwordVerifier?: string;
  version: number;
  updatedAt: number;
}

export interface RoomSummary {
  roomCode: string;
  exists: boolean;
  participantCount: number;
  participants: Array<{ id: string; name: string; avatarColor: string }>;
  hostId: string | null;
  hostTokenHash?: string;
  accessMode: RoomAccessMode;
  allowParticipantUnmute: boolean;
  passwordSalt?: string;
  passwordVerifier?: string;
  version: number;
}

export interface RecentRoomRecord {
  roomCode: string;
  title?: string;
  lastJoinedAt: number;
}

export type ClientWsMessage =
  | {
      type: 'join';
      roomCode: string;
      participant: {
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
    }
  | {
      type: 'media:update';
      isMuted?: boolean;
      isCameraOff?: boolean;
      isScreenSharing?: boolean;
      handRaised?: boolean;
    }
  | {
      type: 'chat:send';
      id: string;
      text: string;
    }
  | {
      type: 'reaction:send';
      id?: string;
      emoji: string;
    }
  | {
      type: 'caption:send';
      id?: string;
      text: string;
      isFinal: boolean;
    }
  | {
      type: 'host:mute-participant';
      targetId: string;
      hostToken?: string;
    }
  | {
      type: 'host:mute-all';
      hostToken?: string;
    }
  | {
      type: 'host:set-allow-unmute';
      allowParticipantUnmute: boolean;
      hostToken?: string;
    }
  | {
      type: 'host:update-access';
      accessMode: RoomAccessMode;
      passwordSalt?: string;
      passwordVerifier?: string;
      hostToken?: string;
    }
  | {
      type: 'host:kick-participant';
      targetId: string;
      hostToken?: string;
    }
  | {
      type: 'webrtc:offer';
      targetId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'webrtc:answer';
      targetId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'webrtc:ice-candidate';
      targetId: string;
      candidate: RTCIceCandidateInit;
    }
  | {
      type: 'ping';
    };

export type ServerWsMessage =
  | {
      type: 'room:state';
      roomCode: string;
      participants: Participant[];
      messages: ChatMessage[];
      roomAccess: RoomAccessState;
    }
  | {
      type: 'room:access-updated';
      roomAccess: RoomAccessState;
    }
  | {
      type: 'host:muted';
      byName: string;
      reason: 'single' | 'all' | 'locked';
    }
  | {
      type: 'host:kicked';
      byName: string;
      reason: string;
    }
  | {
      type: 'join:denied';
      reason: 'wrong_password' | 'kicked';
      message: string;
    }
  | {
      type: 'participant:joined';
      participant: Participant;
    }
  | {
      type: 'participant:updated';
      participant: Participant;
    }
  | {
      type: 'participant:left';
      participantId: string;
    }
  | {
      type: 'chat:message';
      message: ChatMessage;
    }
  | {
      type: 'reaction:event';
      reaction: ReactionEvent;
    }
  | {
      type: 'caption:event';
      caption: CaptionEvent;
    }
  | {
      type: 'webrtc:offer';
      fromId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'webrtc:answer';
      fromId: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'webrtc:ice-candidate';
      fromId: string;
      candidate: RTCIceCandidateInit;
    }
  | {
      type: 'error';
      message: string;
    }
  | {
      type: 'pong';
    };
