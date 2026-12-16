'use client';

import { useAuth } from '../app/providers';
import { Select } from './ui/select';

/** Countries by their name in the user's language; Germany (the first code) stays on top. */
export function CountrySelect({
  id,
  value,
  codes,
  onChange,
}: {
  id: string;
  value: string;
  codes: readonly string[];
  onChange: (code: string) => void;
}) {
  const { session } = useAuth();
  const locale = session?.user.locale ?? 'en';
  const names = new Intl.DisplayNames([locale], { type: 'region' });
  const [first, ...rest] = codes.map((code) => ({ code, name: names.of(code) ?? code }));
  const options = [first!, ...rest.sort((a, b) => a.name.localeCompare(b.name, locale))];
  return (
    <Select id={id} data-testid="country" value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map(({ code, name }) => (
        <option key={code} value={code}>
          {name}
        </option>
      ))}
    </Select>
  );
}
