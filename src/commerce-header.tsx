import type { ReactNode } from 'react';

export interface HeaderLocaleOption {
  code: string;
  label: string;
  shortLabel: string;
}

export interface SegmentedLocaleSwitchProps {
  options: readonly HeaderLocaleOption[];
  value: string;
  label: string;
  onChange: (locale: string) => void;
}

export function SegmentedLocaleSwitch({ options, value, label, onChange }: SegmentedLocaleSwitchProps) {
  return (
    <div className="ryl-header-languages" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.code}
          type="button"
          lang={option.code}
          aria-label={option.shortLabel === option.label ? option.label : `${option.shortLabel} — ${option.label}`}
          aria-pressed={option.code === value}
          onClick={() => onChange(option.code)}
        >
          {option.shortLabel}
        </button>
      ))}
    </div>
  );
}

export interface CommerceHeaderProps {
  brand: {
    href: string;
    label: string;
    image: string;
  };
  scale?: 'compact' | 'touch';
  context?: ReactNode;
  search?: ReactNode;
  languages: SegmentedLocaleSwitchProps;
  trailing?: ReactNode;
}

export function CommerceHeader({
  brand,
  scale = 'compact',
  context,
  search,
  languages,
  trailing,
}: CommerceHeaderProps) {
  return (
    <header className="ryl-commerce-header" data-scale={scale}>
      <div className="ryl-commerce-header-row">
        <a className="ryl-commerce-brand" href={brand.href} aria-label={brand.label}>
          <img src={brand.image} alt="" />
        </a>
        {context && <div className="ryl-commerce-context">{context}</div>}
        <div className="ryl-commerce-actions">
          {search}
          <SegmentedLocaleSwitch {...languages} />
          {trailing}
        </div>
      </div>
    </header>
  );
}
