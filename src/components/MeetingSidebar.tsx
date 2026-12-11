import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Hand,
  Mic,
  MicOff,
  Pin,
  Search,
  Send,
  Video,
  VideoOff,
  X,
} from 'lucide-react';
import type { ChatMessage, Participant } from '../types/meeting';
import { buildShareUrl, formatTimePtBr, getInitials } from '../utils/roomCode';

export type SidebarTab = 'chat' | 'participants' | 'details';

interface MeetingSidebarProps {
  activeTab: SidebarTab;
  onTabChange: (tab: SidebarTab) => void;
  onClose: () => void;
  roomCode: string;
  participants: Participant[];
  localParticipantId: string;
  pinnedId: string | null;
  onTogglePin: (id: string) => void;
  messages: ChatMessage[];
  onSendMessage: (text: string) => void;
}

export function MeetingSidebar({
  activeTab,
  onTabChange,
  onClose,
  roomCode,
  participants,
  localParticipantId,
  pinnedId,
  onTogglePin,
  messages,
  onSendMessage,
}: MeetingSidebarProps) {
  const [draft, setDraft] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (activeTab === 'chat' && messagesContainerRef.current) {
      messagesContainerRef.current.scrollTop = messagesContainerRef.current.scrollHeight;
    }
  }, [activeTab, messages.length]);

  const handleChatSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.trim()) return;
    onSendMessage(draft);
    setDraft('');
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(buildShareUrl(roomCode));
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      // ignore
    }
  };

  const filteredParticipants = participants.filter((p) =>
    p.name.toLowerCase().includes(searchQuery.trim().toLowerCase()),
  );

  // Put raised hands and local user cleanly visible
  const sortedParticipants = [...filteredParticipants].sort((a, b) => {
    if (a.handRaised !== b.handRaised) return a.handRaised ? -1 : 1;
    if (a.id === localParticipantId) return -1;
    if (b.id === localParticipantId) return 1;
    return a.joinedAt - b.joinedAt;
  });

  return (
    <aside className="w-full sm:w-[360px] shrink-0 bg-slate-900 border-l border-slate-800 flex flex-col h-full">
      {/* Header & Tabs */}
      <div className="px-4 pt-3 pb-3 border-b border-slate-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1 p-1 bg-slate-950 rounded-lg">
          <button
            type="button"
            onClick={() => onTabChange('chat')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'chat'
                ? 'bg-slate-800 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Chat
          </button>
          <button
            type="button"
            onClick={() => onTabChange('participants')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
              activeTab === 'participants'
                ? 'bg-slate-800 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Pessoas ({participants.length})
          </button>
          <button
            type="button"
            onClick={() => onTabChange('details')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'details'
                ? 'bg-slate-800 text-white'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Detalhes
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Fechar painel lateral"
          className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Chat Tab */}
      {activeTab === 'chat' && (
        <div className="flex-1 flex flex-col min-h-0">
          <div ref={messagesContainerRef} className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
            {messages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-4 py-8">
                <p className="text-sm font-medium text-slate-300 mb-1">
                  Nenhuma mensagem enviada
                </p>
                <p className="text-xs text-slate-500 leading-relaxed">
                  As mensagens enviadas aqui são visíveis em tempo real para todos os participantes
                  desta sala.
                </p>
              </div>
            ) : (
              messages.map((msg) => {
                const isSelf = msg.senderId === localParticipantId;
                return (
                  <div key={msg.id} className="flex flex-col gap-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-200 truncate">
                        {isSelf ? `${msg.senderName} (Você)` : msg.senderName}
                      </span>
                      <span className="text-[11px] text-slate-500 tabular-nums shrink-0">
                        {formatTimePtBr(msg.timestamp)}
                      </span>
                    </div>
                    <p className="text-sm text-slate-300 leading-relaxed break-words bg-slate-800/70 rounded-xl px-3 py-2 border border-slate-800">
                      {msg.text}
                    </p>
                  </div>
                );
              })
            )}
          </div>

          <form
            onSubmit={handleChatSubmit}
            className="p-3 border-t border-slate-800 bg-slate-900/90 flex items-center gap-2"
          >
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={1000}
              placeholder="Enviar mensagem para todos..."
              aria-label="Mensagem de chat"
              className="flex-1 px-3.5 py-2.5 text-sm bg-slate-950 border border-slate-800 rounded-xl text-white placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
            />
            <button
              type="submit"
              disabled={!draft.trim()}
              aria-label="Enviar mensagem"
              className="w-10 h-10 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-40 disabled:hover:bg-blue-600 text-white flex items-center justify-center transition-colors cursor-pointer shrink-0"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </div>
      )}

      {/* Participants Tab */}
      {activeTab === 'participants' && (
        <div className="flex-1 flex flex-col min-h-0">
          <div className="p-3 border-b border-slate-800">
            <div className="relative">
              <Search
                className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Buscar participante..."
                aria-label="Buscar participante"
                className="w-full pl-9 pr-3 py-2 text-xs bg-slate-950 border border-slate-800 rounded-lg text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
              />
            </div>
          </div>

          <ul className="flex-1 overflow-y-auto divide-y divide-slate-800/70 px-3 py-1">
            {sortedParticipants.map((p) => {
              const isSelf = p.id === localParticipantId;
              const isPinned = pinnedId === p.id;
              return (
                <li
                  key={p.id}
                  className="py-2.5 px-1 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold text-white shrink-0"
                      style={{ backgroundColor: p.avatarColor }}
                    >
                      {getInitials(p.name)}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-100 truncate">
                        {p.name}
                        {isSelf ? ' (Você)' : ''}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {p.isScreenSharing
                          ? 'Apresentando tela'
                          : p.handRaised
                            ? 'Com a mão levantada'
                            : 'Na chamada'}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0 text-slate-400">
                    {p.handRaised && (
                      <Hand
                        className="w-4 h-4 text-amber-400"
                        aria-label="Mão levantada"
                      />
                    )}
                    {p.isMuted ? (
                      <MicOff className="w-4 h-4 text-red-400" aria-label="Sem som" />
                    ) : (
                      <Mic className="w-4 h-4 text-slate-300" aria-label="Com som" />
                    )}
                    {p.isCameraOff ? (
                      <VideoOff className="w-4 h-4 text-slate-500" aria-label="Câmera desligada" />
                    ) : (
                      <Video className="w-4 h-4 text-slate-300" aria-label="Câmera ligada" />
                    )}
                    <button
                      type="button"
                      onClick={() => onTogglePin(p.id)}
                      aria-label={isPinned ? 'Desafixar' : 'Fixar'}
                      className={`p-1 rounded hover:bg-slate-800 transition-colors cursor-pointer ${
                        isPinned ? 'text-blue-400' : 'text-slate-500 hover:text-slate-200'
                      }`}
                    >
                      <Pin className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Details Tab */}
      {activeTab === 'details' && (
        <div className="flex-1 overflow-y-auto p-4 space-y-6">
          <div>
            <h3 className="text-xs font-semibold text-slate-400 mb-2">
              Informações de acesso
            </h3>
            <p className="text-xs text-slate-400 mb-3 leading-relaxed">
              Envie o link abaixo para convidar outras pessoas ou abra em uma segunda aba para
              testar a comunicação ao vivo.
            </p>
            <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-2.5">
              <div className="text-xs font-mono text-slate-300 break-all">
                {buildShareUrl(roomCode)}
              </div>
              <button
                type="button"
                onClick={handleCopy}
                className="w-full py-2 px-3 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                {copiedLink ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                    <span>Link copiado</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Copiar link da reunião</span>
                  </>
                )}
              </button>
            </div>
          </div>

          <div className="pt-4 border-t border-slate-800">
            <h3 className="text-xs font-semibold text-slate-400 mb-3">
              Atalhos de teclado
            </h3>
            <dl className="space-y-2 text-xs">
              <div className="flex items-center justify-between py-1">
                <dt className="text-slate-300">Alternar microfone</dt>
                <dd className="font-mono px-2 py-0.5 bg-slate-800 rounded text-slate-200">M</dd>
              </div>
              <div className="flex items-center justify-between py-1">
                <dt className="text-slate-300">Alternar câmera</dt>
                <dd className="font-mono px-2 py-0.5 bg-slate-800 rounded text-slate-200">V</dd>
              </div>
              <div className="flex items-center justify-between py-1">
                <dt className="text-slate-300">Levantar ou baixar a mão</dt>
                <dd className="font-mono px-2 py-0.5 bg-slate-800 rounded text-slate-200">H</dd>
              </div>
              <div className="flex items-center justify-between py-1">
                <dt className="text-slate-300">Abrir ou fechar chat</dt>
                <dd className="font-mono px-2 py-0.5 bg-slate-800 rounded text-slate-200">C</dd>
              </div>
            </dl>
          </div>
        </div>
      )}
    </aside>
  );
}
