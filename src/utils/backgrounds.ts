export type BackgroundMode = 'none' | 'blur-light' | 'blur-strong' | 'image' | 'custom';

export interface BackgroundOption {
  id: string;
  label: string;
  mode: BackgroundMode;
  imageUrl?: string;
}

export const BACKGROUND_OPTIONS: BackgroundOption[] = [
  {
    id: 'none',
    label: 'Sem fundo',
    mode: 'none',
  },
  {
    id: 'blur-light',
    label: 'Desfoque leve',
    mode: 'blur-light',
  },
  {
    id: 'blur-strong',
    label: 'Desfoque intenso',
    mode: 'blur-strong',
  },
  {
    id: 'close-office',
    label: 'Escritório Próximo',
    mode: 'image',
    imageUrl: '/src/assets/images/bg_close_office_1797109382752.jpg',
  },
  {
    id: 'close-living',
    label: 'Sala Aconchegante',
    mode: 'image',
    imageUrl: '/src/assets/images/bg_close_living_1797109383559.jpg',
  },
  {
    id: 'close-garden',
    label: 'Jardim de Perto',
    mode: 'image',
    imageUrl: '/src/assets/images/bg_close_garden_1797109383583.jpg',
  },
  {
    id: 'close-study',
    label: 'Cantinho de Estudo',
    mode: 'image',
    imageUrl: '/src/assets/images/bg_close_reading_nook_1797109383575.jpg',
  },
  {
    id: 'close-brick',
    label: 'Estúdio Tijolinhos',
    mode: 'image',
    imageUrl: '/src/assets/images/bg_close_brick_loft_1797109383766.jpg',
  },
  {
    id: 'fellowship',
    label: 'Sala de Comunhão',
    mode: 'image',
    imageUrl: '/src/assets/images/bg_real_sala_comunhao_1797109170033.jpg',
  },
  {
    id: 'library',
    label: 'Biblioteca de Estudo',
    mode: 'image',
    imageUrl: '/src/assets/images/bg_real_biblioteca_1797109170718.jpg',
  },
  {
    id: 'office',
    label: 'Escritório Amplo',
    mode: 'image',
    imageUrl: '/src/assets/images/bg_real_escritorio_1797109171208.jpg',
  },
  {
    id: 'living',
    label: 'Sala de Estar',
    mode: 'image',
    imageUrl: '/src/assets/images/bg_real_sala_estar_1797109171469.jpg',
  },
  {
    id: 'garden',
    label: 'Varanda e Jardim',
    mode: 'image',
    imageUrl: '/src/assets/images/bg_real_jardim_1797109171754.jpg',
  },
];

const BG_ID_KEY = 'vertice_meet_background_id';
const CUSTOM_BG_KEY = 'vertice_meet_custom_background';

export function loadSavedBackgroundId(): string {
  try {
    const saved = localStorage.getItem(BG_ID_KEY);
    if (!saved) return 'none';
    if (saved === 'studio') return 'office';
    if (saved === 'custom') return loadCustomBackgroundUrl() ? 'custom' : 'none';
    if (BACKGROUND_OPTIONS.some((o) => o.id === saved)) return saved;
    return 'none';
  } catch {
    return 'none';
  }
}

export function saveBackgroundId(id: string): void {
  try {
    localStorage.setItem(BG_ID_KEY, id);
  } catch {
    // ignore storage errors
  }
}

export function loadCustomBackgroundUrl(): string | null {
  try {
    return localStorage.getItem(CUSTOM_BG_KEY);
  } catch {
    return null;
  }
}

export function saveCustomBackgroundUrl(dataUrl: string | null): void {
  try {
    if (dataUrl) {
      localStorage.setItem(CUSTOM_BG_KEY, dataUrl);
    } else {
      localStorage.removeItem(CUSTOM_BG_KEY);
    }
  } catch {
    // ignore storage quota errors
  }
}

export async function resizeUploadedBackground(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Falha ao ler a imagem selecionada.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Formato de imagem inválido.'));
      img.onload = () => {
        const maxW = 1280;
        const maxH = 720;
        const scale = Math.min(1, maxW / img.width, maxH / img.height);
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Navegador sem suporte para processar imagem.'));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}
