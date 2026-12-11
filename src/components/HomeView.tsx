import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Clock,
  Keyboard,
  Link2,
  MonitorUp,
  Video,
  MessageSquare,
} from 'lucide-react';
import type { RecentRoomRecord } from '../types/meeting';
import { parseRoomInput } from '../utils/roomCode';
import { BrandLogo } from './BrandLogo';

interface HomeViewProps {
  recentRooms: RecentRoomRecord[];
  onCreateMeeting: () => void;
  onJoinCode: (roomCode: string) => void;
  isCreating: boolean;
}

export function HomeView({
  recentRooms,
  onCreateMeeting,
  onJoinCode,
  isCreating,
}: HomeViewProps) {
  const [roomInput, setRoomInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  const formattedClock = new Intl.DateTimeFormat('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(now);

  const formattedDate = new Intl.DateTimeFormat('pt-BR', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(now);

  const handleJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseRoomInput(roomInput);
    if (!parsed) {
      setInputError('Informe um código válido (ex.: abc-defg-hij) ou cole o link da sala.');
      return;
    }
    setInputError(null);
    onJoinCode(parsed);
  };

  return (
    <div className="min-h-dvh bg-slate-50 text-slate-900 flex flex-col">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="border-b border-slate-200 bg-white">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Brand wordmark */}
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
            }}
            className="inline-flex items-center gap-2.5 font-display text-xl font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            <BrandLogo size={36} />
            <span>Rede de Discipulos</span>
          </a>

          {/* Zone 2: Clean single-line nav links */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a
              href="#recursos"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Recursos
            </a>
            <a
              href="#atalhos"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Atalhos
            </a>
            <a
              href="#recentes"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Salas recentes
            </a>
          </nav>

          {/* Zone 3: 1 Primary CTA */}
          <div className="flex items-center gap-4 shrink-0">
            <span className="hidden sm:inline text-sm text-slate-500 tabular-nums whitespace-nowrap">
              {formattedClock} · {formattedDate}
            </span>
            <button
              type="button"
              onClick={onCreateMeeting}
              disabled={isCreating}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
            >
              {isCreating ? 'Criando sala...' : 'Nova reunião'}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1">
        <section className="max-w-7xl mx-auto px-6 py-12 lg:py-20">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-stretch">
            {/* Left Column: Primary workflow */}
            <div className="lg:col-span-6 flex flex-col justify-center">
              <p className="text-sm font-medium text-blue-600 mb-3">
                O lugar onde os discipulos sentam para aprender
              </p>
              <h1
                className="font-display font-bold tracking-tight text-slate-900 mb-5"
                style={{
                  fontSize: 'clamp(2.25rem, 3.8vw, 3.35rem)',
                  lineHeight: 1.1,
                  textWrap: 'balance',
                }}
              >
                Rede de Discipulos
              </h1>
              <p className="text-base text-slate-600 leading-relaxed max-w-xl mb-8">
                Aqui é nosso lugar de encontro. Um lugar onde temos comunhão com a Palavra e com
                os irmãos. Aqui sentamos para aprender!
              </p>

              {/* Action Controls */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 mb-3">
                <button
                  type="button"
                  onClick={onCreateMeeting}
                  disabled={isCreating}
                  className="inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
                >
                  <Video className="w-4 h-4" aria-hidden="true" />
                  <span>{isCreating ? 'Gerando sala...' : 'Nova reunião'}</span>
                </button>

                <form onSubmit={handleJoinSubmit} className="flex-1 flex items-center gap-2">
                  <div className="relative flex-1">
                    <Link2
                      className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                      aria-hidden="true"
                    />
                    <input
                      type="text"
                      value={roomInput}
                      onChange={(e) => {
                        setRoomInput(e.target.value);
                        if (inputError) setInputError(null);
                      }}
                      placeholder="Digite um código ou cole o link"
                      aria-label="Código ou link da reunião"
                      className="w-full pl-10 pr-4 py-3 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/15"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={!roomInput.trim()}
                    className="px-4 py-3 text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-40 disabled:hover:bg-white rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    Entrar
                  </button>
                </form>
              </div>

              {inputError ? (
                <p role="alert" className="text-sm text-red-600 mb-4">
                  {inputError}
                </p>
              ) : (
                <p className="text-xs text-slate-500 mb-8">
                  Compartilhe o link da sala para conectar outras abas ou dispositivos na mesma chamada.
                </p>
              )}

              {/* Recent Rooms List */}
              <div id="recentes" className="pt-6 border-t border-slate-200">
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-sm font-semibold text-slate-900">Salas recentes</h2>
                  <span className="text-xs text-slate-500 tabular-nums">
                    {recentRooms.length} {recentRooms.length === 1 ? 'sala' : 'salas'}
                  </span>
                </div>

                {recentRooms.length === 0 ? (
                  <p className="text-sm text-slate-500 py-2">
                    Nenhuma chamada recente ainda. Inicie uma nova reunião para gerar um código.
                  </p>
                ) : (
                  <ul className="divide-y divide-slate-200 border border-slate-200 rounded-xl bg-white">
                    {recentRooms.map((item) => (
                      <li key={item.roomCode}>
                        <button
                          type="button"
                          onClick={() => onJoinCode(item.roomCode)}
                          className="w-full px-4 py-3 flex items-center justify-between gap-4 text-left hover:bg-slate-50 transition-colors cursor-pointer"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <Clock className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
                            <div className="min-w-0">
                              <span className="font-mono text-sm font-medium text-slate-900 block truncate">
                                {item.roomCode}
                              </span>
                              <span className="text-xs text-slate-500 tabular-nums">
                                Último acesso em{' '}
                                {new Intl.DateTimeFormat('pt-BR', {
                                  day: '2-digit',
                                  month: '2-digit',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                }).format(new Date(item.lastJoinedAt))}
                              </span>
                            </div>
                          </div>
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 whitespace-nowrap shrink-0">
                            Voltar
                            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            {/* Right Column: Editorial Studio Visual */}
            <div className="lg:col-span-6 flex">
              <div className="w-full rounded-2xl border border-slate-200 bg-white overflow-hidden flex flex-col">
                <div className="relative flex-1 min-h-[280px] bg-slate-900">
                  {!imgFailed ? (
                    <img
                      src="/src/assets/images/studio_meeting_workspace_1796951547820.jpg"
                      alt="Ambiente moderno de trabalho durante uma chamada de vídeo"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      onError={() => setImgFailed(true)}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full min-h-[320px] bg-gradient-to-br from-slate-800 via-slate-900 to-slate-950 flex flex-col items-center justify-center p-8 text-center">
                      <Video className="w-10 h-10 text-blue-400 mb-3" aria-hidden="true" />
                      <p className="text-base font-medium text-white">Sala pronta para começar</p>
                      <p className="text-sm text-slate-400 mt-1">
                        Áudio, vídeo e compartilhamento em tempo real
                      </p>
                    </div>
                  )}
                </div>
                <div className="px-6 py-4 bg-white border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="text-sm font-medium text-slate-900">
                    Pré-sala com teste de áudio e vídeo
                  </div>
                  <div className="text-xs text-slate-500">
                    Conexão direta · Sem instalação · Link compartilhável
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Capabilities Strip */}
        <section id="recursos" className="border-t border-slate-200 bg-white">
          <div className="max-w-7xl mx-auto px-6 py-12 grid grid-cols-1 md:grid-cols-3 gap-8">
            <div className="flex flex-col">
              <Video className="w-5 h-5 text-blue-600 mb-3" aria-hidden="true" />
              <h3 className="text-base font-semibold text-slate-900 mb-1.5">
                Vídeo e áudio em tempo real
              </h3>
              <p className="text-sm text-slate-600 leading-relaxed">
                Transmissão WebRTC ponto a ponto com detecção automática de quem está falando e
                troca rápida de câmera ou microfone.
              </p>
            </div>

            <div className="flex flex-col">
              <MonitorUp className="w-5 h-5 text-blue-600 mb-3" aria-hidden="true" />
              <h3 className="text-base font-semibold text-slate-900 mb-1.5">
                Compartilhamento de tela e destaque
              </h3>
              <p className="text-sm text-slate-600 leading-relaxed">
                Apresente janelas, abas ou a tela inteira com layout em destaque automático e
                fixação manual de participantes.
              </p>
            </div>

            <div className="flex flex-col">
              <MessageSquare className="w-5 h-5 text-blue-600 mb-3" aria-hidden="true" />
              <h3 className="text-base font-semibold text-slate-900 mb-1.5">
                Chat, reações e legendas ao vivo
              </h3>
              <p className="text-sm text-slate-600 leading-relaxed">
                Troque mensagens na barra lateral, envie reações instantâneas, levante a mão e
                ative legendas automáticas em português.
              </p>
            </div>
          </div>
        </section>

        {/* Keyboard Shortcuts Reference */}
        <section id="atalhos" className="border-t border-slate-200 bg-slate-50">
          <div className="max-w-7xl mx-auto px-6 py-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div className="flex items-center gap-3">
              <Keyboard className="w-5 h-5 text-slate-500 shrink-0" aria-hidden="true" />
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Atalhos rápidos durante a chamada
                </h3>
                <p className="text-xs text-slate-500">
                  Use o teclado quando não estiver digitando no chat
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-6 text-sm text-slate-700">
              <div className="flex items-center gap-2">
                <kbd className="px-2 py-1 font-mono text-xs bg-white border border-slate-300 rounded text-slate-800">
                  M
                </kbd>
                <span>Microfone</span>
              </div>
              <div className="flex items-center gap-2">
                <kbd className="px-2 py-1 font-mono text-xs bg-white border border-slate-300 rounded text-slate-800">
                  V
                </kbd>
                <span>Câmera</span>
              </div>
              <div className="flex items-center gap-2">
                <kbd className="px-2 py-1 font-mono text-xs bg-white border border-slate-300 rounded text-slate-800">
                  H
                </kbd>
                <span>Levantar mão</span>
              </div>
              <div className="flex items-center gap-2">
                <kbd className="px-2 py-1 font-mono text-xs bg-white border border-slate-300 rounded text-slate-800">
                  C
                </kbd>
                <span>Abrir chat</span>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="max-w-7xl mx-auto px-6 py-6 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="inline-flex items-center gap-2.5 font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            <BrandLogo size={30} />
            <span>Rede Apostólica Atos</span>
          </div>

          <div className="flex flex-wrap items-center gap-6 text-xs text-slate-500">
            <a href="#recursos" className="hover:text-slate-800 transition-colors">
              Recursos
            </a>
            <a href="#atalhos" className="hover:text-slate-800 transition-colors">
              Atalhos
            </a>
            <a href="#recentes" className="hover:text-slate-800 transition-colors">
              Salas recentes
            </a>
            <span>© {now.getFullYear()} Rede Apostólica Atos</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
