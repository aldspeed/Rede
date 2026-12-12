import { useRef, useState } from 'react';
import { Ban, Check, Droplets, Image as ImageIcon, Loader2, Upload } from 'lucide-react';
import { BACKGROUND_OPTIONS, resizeUploadedBackground } from '../utils/backgrounds';

interface BackgroundPickerProps {
  selectedId: string;
  customImageUrl: string | null;
  onSelect: (id: string) => void;
  onUploadCustom: (dataUrl: string) => void;
  isInitializing?: boolean;
  error?: string | null;
  theme?: 'light' | 'dark';
}

export function BackgroundPicker({
  selectedId,
  customImageUrl,
  onSelect,
  onUploadCustom,
  isInitializing = false,
  error = null,
  theme = 'light',
}: BackgroundPickerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});

  const isDark = theme === 'dark';

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setUploadError('Escolha um arquivo de imagem (JPG, PNG ou WebP).');
      return;
    }
    try {
      setUploadError(null);
      const dataUrl = await resizeUploadedBackground(file);
      onUploadCustom(dataUrl);
      onSelect('custom');
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Não foi possível carregar a imagem.');
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ImageIcon
            className={`w-4 h-4 ${isDark ? 'text-blue-400' : 'text-blue-600'}`}
            aria-hidden="true"
          />
          <span
            className={`text-xs font-semibold ${isDark ? 'text-slate-100' : 'text-slate-900'}`}
          >
            Ambientes de fundo
          </span>
        </div>

        <div className="flex items-center gap-2">
          {isInitializing && (
            <span
              className={`inline-flex items-center gap-1.5 text-xs ${
                isDark ? 'text-blue-300' : 'text-blue-600'
              }`}
            >
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              <span>Aplicando...</span>
            </span>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={(e) => {
              void handleFileChange(e);
            }}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
              isDark
                ? 'bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700'
                : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
            }`}
          >
            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Enviar imagem</span>
          </button>
        </div>
      </div>

      {(error || uploadError) && (
        <p
          role="alert"
          className={`text-xs px-3 py-2 rounded-lg border ${
            isDark
              ? 'bg-amber-500/15 border-amber-500/35 text-amber-200'
              : 'bg-amber-50 border-amber-200 text-amber-900'
          }`}
        >
          {uploadError || error}
        </p>
      )}

      <div className="grid grid-cols-3 sm:grid-cols-4 gap-2.5 max-h-64 overflow-y-auto pr-1">
        {BACKGROUND_OPTIONS.map((option) => {
          const isSelected = selectedId === option.id;
          return (
            <button
              key={option.id}
              type="button"
              onClick={() => onSelect(option.id)}
              aria-pressed={isSelected}
              className={`group relative rounded-xl overflow-hidden text-left border transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
                isSelected
                  ? 'border-blue-600 ring-2 ring-blue-600/40'
                  : isDark
                    ? 'border-slate-700 hover:border-slate-500 bg-slate-950'
                    : 'border-slate-200 hover:border-slate-400 bg-slate-100'
              }`}
            >
              <div className="aspect-video w-full relative overflow-hidden flex items-center justify-center">
                {option.mode === 'none' && (
                  <div
                    className={`w-full h-full flex items-center justify-center ${
                      isDark ? 'bg-slate-900 text-slate-300' : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    <Ban className="w-5 h-5" aria-hidden="true" />
                  </div>
                )}

                {option.mode === 'blur-light' && (
                  <div
                    className={`w-full h-full flex items-center justify-center ${
                      isDark
                        ? 'bg-gradient-to-br from-slate-800 to-slate-700 text-slate-200'
                        : 'bg-gradient-to-br from-slate-200 to-slate-300 text-slate-700'
                    }`}
                  >
                    <Droplets className="w-5 h-5 opacity-80" aria-hidden="true" />
                  </div>
                )}

                {option.mode === 'blur-strong' && (
                  <div
                    className={`w-full h-full flex items-center justify-center ${
                      isDark
                        ? 'bg-gradient-to-br from-slate-800 via-blue-950 to-slate-900 text-blue-200'
                        : 'bg-gradient-to-br from-slate-300 via-blue-100 to-slate-300 text-blue-900'
                    }`}
                  >
                    <Droplets className="w-5 h-5" aria-hidden="true" />
                  </div>
                )}

                {option.imageUrl && !failedImages[option.id] && (
                  <img
                    src={option.imageUrl}
                    alt={option.label}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    onError={() =>
                      setFailedImages((prev) => ({
                        ...prev,
                        [option.id]: true,
                      }))
                    }
                    className="w-full h-full object-cover"
                  />
                )}

                {option.imageUrl && failedImages[option.id] && (
                  <div
                    className={`w-full h-full flex items-center justify-center ${
                      isDark ? 'bg-slate-800 text-slate-400' : 'bg-slate-200 text-slate-500'
                    }`}
                  >
                    <ImageIcon className="w-5 h-5" aria-hidden="true" />
                  </div>
                )}

                {isSelected && (
                  <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center">
                    <Check className="w-3 h-3" aria-hidden="true" />
                  </span>
                )}
              </div>

              <div
                className={`px-2 py-1.5 text-[11px] font-medium truncate ${
                  isDark ? 'bg-slate-900 text-slate-200' : 'bg-white text-slate-800'
                }`}
              >
                {option.label}
              </div>
            </button>
          );
        })}

        {customImageUrl && (
          <button
            type="button"
            onClick={() => onSelect('custom')}
            aria-pressed={selectedId === 'custom'}
            className={`group relative rounded-xl overflow-hidden text-left border transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
              selectedId === 'custom'
                ? 'border-blue-600 ring-2 ring-blue-600/40'
                : isDark
                  ? 'border-slate-700 hover:border-slate-500 bg-slate-950'
                  : 'border-slate-200 hover:border-slate-400 bg-slate-100'
            }`}
          >
            <div className="aspect-video w-full relative overflow-hidden">
              <img
                src={customImageUrl}
                alt="Seu fundo personalizado"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
              {selectedId === 'custom' && (
                <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center">
                  <Check className="w-3 h-3" aria-hidden="true" />
                </span>
              )}
            </div>
            <div
              className={`px-2 py-1.5 text-[11px] font-medium truncate ${
                isDark ? 'bg-slate-900 text-slate-200' : 'bg-white text-slate-800'
              }`}
            >
              Sua imagem
            </div>
          </button>
        )}
      </div>
    </div>
  );
}
