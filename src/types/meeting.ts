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

export interface RoomSummary {
  roomCode: string;
  exists: boolean;
  participantCount: number;
  participants: Array<{ id: string; name: string; avatarColor: string }>;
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
