'use client';

import type { SiteIconName, SiteIconType } from '@clipper/shared';
import {
  AudioLines,
  Headphones,
  Mic,
  Radio,
  Scissors,
  Waves,
} from 'lucide-react';

export const PRESET_ICON_COMPONENTS: Record<
  SiteIconName,
  React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>
> = {
  'audio-lines': AudioLines,
  mic: Mic,
  radio: Radio,
  scissors: Scissors,
  waves: Waves,
  headphones: Headphones,
};

interface BrandIconProps {
  iconType: SiteIconType;
  iconName: SiteIconName;
  iconDataUrl: string | null;
  className?: string;
  sizePx?: number;
}

export function BrandIcon({
  iconType,
  iconName,
  iconDataUrl,
  className = 'h-5 w-5',
  sizePx = 24,
}: BrandIconProps) {
  if (iconType === 'custom' && iconDataUrl) {
    return (
      <img
        src={iconDataUrl}
        alt=""
        width={sizePx}
        height={sizePx}
        className={`${className} rounded-md object-contain`}
      />
    );
  }

  const Icon = PRESET_ICON_COMPONENTS[iconName] ?? AudioLines;
  return <Icon className={className} aria-hidden={true} />;
}
