import { WORLD_COUNTRIES } from './worldData';

export interface PhoneCountryOption {
  code: string;
  name: string;
  flag: string;
  dialCode: string;
}

const PRIORITY_COUNTRIES: PhoneCountryOption[] = [
  { code: 'IN', name: 'India', flag: '🇮🇳', dialCode: '+91' },
  { code: 'US', name: 'United States', flag: '🇺🇸', dialCode: '+1' },
  { code: 'GB', name: 'United Kingdom', flag: '🇬🇧', dialCode: '+44' },
  { code: 'AE', name: 'United Arab Emirates', flag: '🇦🇪', dialCode: '+971' },
  { code: 'SA', name: 'Saudi Arabia', flag: '🇸🇦', dialCode: '+966' },
  { code: 'CA', name: 'Canada', flag: '🇨🇦', dialCode: '+1' },
  { code: 'AU', name: 'Australia', flag: '🇦🇺', dialCode: '+61' },
  { code: 'SG', name: 'Singapore', flag: '🇸🇬', dialCode: '+65' },
  { code: 'DE', name: 'Germany', flag: '🇩🇪', dialCode: '+49' },
  { code: 'FR', name: 'France', flag: '🇫🇷', dialCode: '+33' },
  { code: 'PK', name: 'Pakistan', flag: '🇵🇰', dialCode: '+92' },
  { code: 'BD', name: 'Bangladesh', flag: '🇧🇩', dialCode: '+880' },
  { code: 'NP', name: 'Nepal', flag: '🇳🇵', dialCode: '+977' },
  { code: 'LK', name: 'Sri Lanka', flag: '🇱🇰', dialCode: '+94' },
  { code: 'MY', name: 'Malaysia', flag: '🇲🇾', dialCode: '+60' },
  { code: 'ID', name: 'Indonesia', flag: '🇮🇩', dialCode: '+62' },
  { code: 'PH', name: 'Philippines', flag: '🇵🇭', dialCode: '+63' },
  { code: 'QA', name: 'Qatar', flag: '🇶🇦', dialCode: '+974' },
  { code: 'KW', name: 'Kuwait', flag: '🇰🇼', dialCode: '+965' },
  { code: 'OM', name: 'Oman', flag: '🇴🇲', dialCode: '+968' },
];

export const PHONE_COUNTRIES: PhoneCountryOption[] = (() => {
  const seen = new Set<string>();
  const list: PhoneCountryOption[] = [];

  for (const c of PRIORITY_COUNTRIES) {
    if (!seen.has(c.code)) {
      seen.add(c.code);
      list.push(c);
    }
  }

  for (const wc of WORLD_COUNTRIES) {
    if (!wc.dialCode || seen.has(wc.code)) continue;
    seen.add(wc.code);
    list.push({
      code: wc.code,
      name: wc.name,
      flag: wc.flag,
      dialCode: wc.dialCode,
    });
  }

  return list;
})();

export function getDialCodeForCountryName(countryName?: string | null): string {
  if (!countryName) return '+91';
  const match = PHONE_COUNTRIES.find(
    (c) => c.name.toLowerCase() === countryName.trim().toLowerCase()
  );
  return match?.dialCode || '+91';
}

export function splitE164PhoneNumber(
  rawPhone?: string | null,
  fallbackCountryName?: string | null
): { dialCode: string; localNumber: string } {
  const defaultDial = getDialCodeForCountryName(fallbackCountryName);
  if (!rawPhone || typeof rawPhone !== 'string') {
    return { dialCode: defaultDial, localNumber: '' };
  }
  const clean = rawPhone.trim().replace(/\s+/g, '');
  if (!clean) {
    return { dialCode: defaultDial, localNumber: '' };
  }
  if (!clean.startsWith('+')) {
    return { dialCode: defaultDial, localNumber: clean.replace(/\D/g, '') };
  }

  // Match longest known dial code first (+971 before +97 / +1)
  const uniqueDialCodes = Array.from(
    new Set(PHONE_COUNTRIES.map((c) => c.dialCode).filter(Boolean))
  ).sort((a, b) => b.length - a.length);

  for (const dc of uniqueDialCodes) {
    if (clean.startsWith(dc)) {
      const rest = clean.slice(dc.length).replace(/\D/g, '');
      return { dialCode: dc, localNumber: rest };
    }
  }

  return { dialCode: defaultDial, localNumber: clean.slice(1).replace(/\D/g, '') };
}
