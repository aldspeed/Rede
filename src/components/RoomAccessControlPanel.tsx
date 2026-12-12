import { useEffect, useState } from 'react';
import { Eye, EyeOff, Globe, KeyRound, ShieldCheck } from 'lucide-react';
import type { RoomAccessMode, RoomAccessState } from '../types/meeting';

interface RoomAccessControlPanelProps {
  roomAccess: RoomAccessState;
  onUpdateRoomAccess: (accessMode: RoomAccessMode, password?: string) => Promise<void>;
  title?: string;
}

export function RoomAccessControlPanel({
  roomAccess,
  onUpdateRoomAccess,
  title = 'Controle de acesso da sala',
}: RoomAccessControlPanelProps) {
  const [selectedMode, setSelectedMode] = useState<RoomAccessMode>(roomAccess.accessMode);
  const [passwordDraft, setPasswordDraft] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [accessFeedback, setAccessFeedback] = useState<string | null>(null);
  const [accessError, setAccessError] = useState<string | null>(null);
  const [isSavingAccess, setIsSavingAccess] = useState(false);

  useEffect(() => {
    setSelectedMode(roomAccess.accessMode);
  }, [roomAccess.accessMode]);

  const handleSelectAccessMode = async (mode: RoomAccessMode) => {
    setSelectedMode(mode);
    setAccessError(null);
    setAccessFeedback(null);
    if (mode === 'open' && roomAccess.accessMode !== 'open') {
      setIsSavingAccess(true);
      try {
        await onUpdateRoomAccess('open');
        setPasswordDraft('');
        setAccessFeedback('Sala aberta a todos os participantes.');
        window.setTimeout(() => setAccessFeedback(null), 3000);
      } catch (err) {
        setAccessError(err instanceof Error ? err.message : 'Erro ao atualizar acesso.');
      } finally {
        setIsSavingAccess(false);
      }
    }
  };

  const handleSavePasswordAccess = async (e: React.FormEvent) => {
    e.preventDefault();
    setAccessError(null);
    setAccessFeedback(null);
    if (!passwordDraft.trim()) {
      setAccessError('Digite uma senha para proteger a sala.');
      return;
    }
    setIsSavingAccess(true);
    try {
      await onUpdateRoomAccess('password', passwordDraft.trim());
      setPasswordDraft('');
      setAccessFeedback('Sala restrita com senha atualizada.');
      window.setTimeout(() => setAccessFeedback(null), 3000);
    } catch (err) {
      setAccessError(err instanceof Error ? err.message : 'Erro ao salvar senha.');
    } finally {
      setIsSavingAccess(false);
    }
  };

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-300">{title}</span>
        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-400">
          <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Adm</span>
        </span>
      </div>

      <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
        <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-900 rounded-lg border border-slate-800">
          <button
            type="button"
            disabled={isSavingAccess}
            onClick={() => {
              void handleSelectAccessMode('open');
            }}
            className={`py-2 px-2.5 rounded-md text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
              selectedMode === 'open'
                ? 'bg-blue-600 text-white'
                : 'text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
          >
            <Globe className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Aberta a todos</span>
          </button>
          <button
            type="button"
            disabled={isSavingAccess}
            onClick={() => {
              void handleSelectAccessMode('password');
            }}
            className={`py-2 px-2.5 rounded-md text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
              selectedMode === 'password'
                ? 'bg-amber-600 text-white'
                : 'text-slate-300 hover:text-white hover:bg-slate-800'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Com senha</span>
          </button>
        </div>

        {selectedMode === 'password' ? (
          <form onSubmit={handleSavePasswordAccess} className="space-y-2.5">
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                value={passwordDraft}
                onChange={(e) => {
                  setPasswordDraft(e.target.value);
                  if (accessError) setAccessError(null);
                }}
                autoComplete="new-password"
                maxLength={48}
                placeholder={
                  roomAccess.accessMode === 'password'
                    ? 'Digite nova senha para alterar'
                    : 'Defina uma senha para a sala'
                }
                aria-label="Senha da sala"
                className="w-full pl-3 pr-9 py-2 text-xs bg-slate-900 border border-slate-700 rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
              >
                {showPassword ? (
                  <EyeOff className="w-3.5 h-3.5" />
                ) : (
                  <Eye className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
            <button
              type="submit"
              disabled={isSavingAccess}
              className="w-full py-2 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-xs font-semibold text-white transition-colors cursor-pointer"
            >
              {roomAccess.accessMode === 'password'
                ? 'Atualizar senha da sala'
                : 'Ativar acesso com senha'}
            </button>
          </form>
        ) : (
          <p className="text-[11px] text-slate-400 leading-relaxed">
            A sala está aberta para qualquer pessoa que receber o link de convite.
          </p>
        )}

        {accessError && (
          <p role="alert" className="text-xs text-red-400">
            {accessError}
          </p>
        )}
        {accessFeedback && (
          <p className="text-xs text-emerald-400 font-medium">{accessFeedback}</p>
        )}
      </div>
    </div>
  );
}
