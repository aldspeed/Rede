import { useState } from 'react';

interface BrandLogoProps {
  size?: number;
  className?: string;
}

export function BrandLogo({ size = 32, className = '' }: BrandLogoProps) {
  const [imgError, setImgError] = useState(false);

  if (imgError) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className={`shrink-0 ${className}`}
      >
        <rect width="32" height="32" rx="8" fill="#2563EB" />
        <path
          d="M16 9.5L9.75 20.25H22.25L16 9.5Z"
          stroke="#FFFFFF"
          strokeWidth="1.75"
          strokeLinejoin="round"
        />
        <circle cx="16" cy="9.5" r="2.25" fill="#FFFFFF" />
        <circle cx="9.75" cy="20.25" r="2.25" fill="#FFFFFF" />
        <circle cx="22.25" cy="20.25" r="2.25" fill="#FFFFFF" />
      </svg>
    );
  }

  return (
    <span
      className={`inline-flex items-center justify-center shrink-0 rounded-lg bg-white border border-slate-200/80 overflow-hidden p-0.5 ${className}`}
      style={{ width: size, height: size }}
    >
      <img
        src="/assets/aistudio/Logo_913a9be4.jpeg"
        alt="Logo Rede Apostólica Atos"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setImgError(true)}
        className="w-full h-full object-contain"
      />
    </span>
  );
}
