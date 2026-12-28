import { useId } from 'react';
import { cn } from '@/ui/lib/utils';

export function VaultLogo({ className }: { className?: string }) {
  const uid = useId().replace(/:/g, '');
  const bgId = `dokeep-bg-${uid}`;
  const glowId = `dokeep-glow-${uid}`;
  const rimId = `dokeep-rim-${uid}`;
  const ribbonId = `dokeep-ribbon-${uid}`;
  const sparkId = `dokeep-spark-${uid}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 128 128"
      aria-hidden="true"
      className={cn('shrink-0', className)}
    >
      <defs>
        <linearGradient id={bgId} x1="12" y1="8" x2="116" y2="120" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#182235" />
          <stop offset="55%" stopColor="#0D1422" />
          <stop offset="100%" stopColor="#060911" />
        </linearGradient>
        <radialGradient id={glowId} cx="50%" cy="38%" r="55%">
          <stop offset="0%" stopColor="#14B8A6" stopOpacity="0.34" />
          <stop offset="100%" stopColor="#14B8A6" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={rimId} x1="16" y1="10" x2="112" y2="118" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.22" />
          <stop offset="50%" stopColor="#2DD4BF" stopOpacity="0.14" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.04" />
        </linearGradient>
        <linearGradient
          id={ribbonId}
          x1="34"
          y1="24"
          x2="94"
          y2="104"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#5EEAD4" />
          <stop offset="48%" stopColor="#14B8A6" />
          <stop offset="100%" stopColor="#0D9488" />
        </linearGradient>
        <linearGradient
          id={sparkId}
          x1="92"
          y1="16"
          x2="110"
          y2="38"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#F0FDFA" />
          <stop offset="100%" stopColor="#5EEAD4" />
        </linearGradient>
      </defs>

      <rect x="6" y="6" width="116" height="116" rx="28" fill={`url(#${bgId})`} />
      <rect x="6" y="6" width="116" height="116" rx="28" fill={`url(#${glowId})`} />
      <rect
        x="7.5"
        y="7.5"
        width="113"
        height="113"
        rx="26.5"
        fill="none"
        stroke={`url(#${rimId})`}
        strokeWidth="3"
      />
      <path
        d="M37 28 H85 C91.075 28 96 32.925 96 39 V101.2 C96 104.2 92.6 105.9 90.2 104.1 L61 82.6 L31.8 104.1 C29.4 105.9 26 104.2 26 101.2 V39 C26 32.925 30.925 28 37 28 Z"
        fill={`url(#${ribbonId})`}
      />
      <path
        d="M44 47 L57 57.5 L44 68"
        fill="none"
        stroke="#08111E"
        strokeWidth="7.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <line
        x1="64"
        y1="68"
        x2="78"
        y2="68"
        stroke="#08111E"
        strokeWidth="7.5"
        strokeLinecap="round"
      />
      <path
        d="M101 16 C101.8 23.2 103.8 25.2 111 26 C103.8 26.8 101.8 28.8 101 36 C100.2 28.8 98.2 26.8 91 26 C98.2 25.2 100.2 23.2 101 16 Z"
        fill={`url(#${sparkId})`}
      />
    </svg>
  );
}
