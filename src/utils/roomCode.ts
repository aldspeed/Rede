import type { RecentRoomRecord } from '../types/meeting';

const AVATAR_COLORS = [
  '#2563EB',
  '#0D9488',
  '#4F46E5',
  '#D97706',
  '#059669',
  '#E11D48',
  '#0284C7',
  '#7C3AED',
];

const RECENT_ROOMS_KEY = 'vertice_meet_recent_rooms_v1';
const USER_NAME_KEY = 'vertice_meet_display_name_v1';

export function getParticipantId(): string {
  const key = 'vertice_meet_session_participant_id';
  let existing = sessionStorage.getItem(key);
  if (!existing) {
    existing =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `p-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    sessionStorage.setItem(key, existing);
  }
  return existing;
}

export function getAvatarColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'VC';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function normalizeCanonicalRoomCode(raw: string): string {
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

export function parseRoomInput(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  try {
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      const url = new URL(trimmed);
      const fromQuery = url.searchParams.get('sala') || url.searchParams.get('room');
      if (fromQuery) {
        const cleaned = normalizeCanonicalRoomCode(fromQuery);
        return cleaned.length >= 3 ? cleaned : null;
      }
      const segments = url.pathname.split('/').filter(Boolean);
      const last = segments[segments.length - 1];
      if (last) {
        const cleaned = normalizeCanonicalRoomCode(last);
        return cleaned.length >= 3 ? cleaned : null;
      }
    }
  } catch {
    // Fallback to raw parsing
  }

  const cleaned = normalizeCanonicalRoomCode(trimmed);
  if (cleaned.length < 3) return null;
  return cleaned;
}

export function buildShareUrl(roomCode: string): string {
  const url = new URL(window.location.href);
  url.search = `?sala=${encodeURIComponent(roomCode)}`;
  url.hash = '';
  return url.toString();
}

export function formatDuration(totalSeconds: number): string {
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hrs > 0) {
    return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

export function formatTimePtBr(timestamp: number): string {
  return new Intl.DateTimeFormat('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(timestamp));
}

export function loadSavedName(): string {
  try {
    return localStorage.getItem(USER_NAME_KEY) || '';
  } catch {
    return '';
  }
}

export function saveDisplayName(name: string): void {
  try {
    localStorage.setItem(USER_NAME_KEY, name.trim());
  } catch {
    // ignore storage failures
  }
}

export function loadRecentRooms(): RecentRoomRecord[] {
  try {
    const raw = localStorage.getItem(RECENT_ROOMS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as RecentRoomRecord[];
    return Array.isArray(parsed) ? parsed.slice(0, 5) : [];
  } catch {
    return [];
  }
}

export function saveRecentRoom(roomCode: string, title?: string): RecentRoomRecord[] {
  const existing = loadRecentRooms().filter((r) => r.roomCode !== roomCode);
  const next: RecentRoomRecord[] = [
    { roomCode, title, lastJoinedAt: Date.now() },
    ...existing,
  ].slice(0, 5);
  try {
    localStorage.setItem(RECENT_ROOMS_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}
