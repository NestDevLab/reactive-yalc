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

type CommerceHeaderBrand = {
  label: string;
  image: string;
} & (
  | { href: string; onActivate?: never; disabled?: never }
  | { href?: never; onActivate: () => void; disabled?: boolean }
);

export interface CommerceHeaderProps {
  brand: CommerceHeaderBrand;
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
  const image = <img src={brand.image} alt="" />;
  const hasContext = context != null && typeof context !== 'boolean' && context !== '';
  return (
    <header className="ryl-commerce-header" data-scale={scale}>
      <div className="ryl-commerce-header-row">
        {brand.href !== undefined ? (
          <a className="ryl-commerce-brand" href={brand.href} aria-label={brand.label}>{image}</a>
        ) : (
          <button
            className="ryl-commerce-brand"
            type="button"
            aria-label={brand.label}
            onClick={brand.onActivate}
            disabled={brand.disabled}
          >
            {image}
          </button>
        )}
        {hasContext && <div className="ryl-commerce-context">{context}</div>}
        <div className="ryl-commerce-actions">
          {search}
          <SegmentedLocaleSwitch {...languages} />
          {trailing}
        </div>
      </div>
    </header>
  );
}
