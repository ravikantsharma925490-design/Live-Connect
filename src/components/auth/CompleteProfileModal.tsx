import React, { useState } from 'react';
import { Phone, ShieldCheck, AlertCircle, ChevronDown, LogOut } from 'lucide-react';
import { PHONE_COUNTRIES, getDialCodeForCountryName } from '@/src/lib/phoneCountries';

interface CompleteProfileModalProps {
  isOpen: boolean;
  defaultCountry?: string | null;
  onComplete: (details: {
    phoneNumber: string;
    countryDialCode: string;
    age: number;
    ageConfirmed: boolean;
  }) => Promise<void>;
  onSignOut: () => Promise<void> | void;
}

export const CompleteProfileModal: React.FC<CompleteProfileModalProps> = ({
  isOpen,
  defaultCountry,
  onComplete,
  onSignOut,
}) => {
  const [countryDialCode, setCountryDialCode] = useState(() => getDialCodeForCountryName(defaultCountry));
  const [phoneNumber, setPhoneNumber] = useState('');
  const [age, setAge] = useState('');
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const digits = phoneNumber.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) {
      setError('Please enter a valid phone number.');
      return;
    }

    const parsedAge = Number(age);
    if (!age.trim() || !Number.isFinite(parsedAge) || !Number.isInteger(parsedAge) || parsedAge < 1 || parsedAge > 120) {
      setError('Please enter a valid age.');
      return;
    }
    if (parsedAge < 18) {
      setError('LiveConnect is only for people aged 18 and above');
      return;
    }
    if (!ageConfirmed) {
      setError('Please confirm that you are 18 or older.');
      return;
    }

    setSubmitting(true);
    try {
      await onComplete({
        phoneNumber: phoneNumber.trim(),
        countryDialCode,
        age: parsedAge,
        ageConfirmed: true,
      });
    } catch (err: any) {
      setError(err?.message || 'Failed to save your details. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <div className="w-full max-w-md rounded-3xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-2xl p-6 md:p-8 space-y-5">
        <div className="text-center space-y-1.5">
          <div className="w-12 h-12 rounded-2xl bg-blue-600/15 text-blue-600 dark:text-blue-400 flex items-center justify-center mx-auto">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <h2 className="text-xl font-extrabold text-neutral-900 dark:text-white">
            Complete your profile
          </h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Please add your phone number and confirm your age (18+) to continue using LiveConnect.
          </p>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-300 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300 mb-1.5">
              Phone Number <span className="text-rose-500">*</span>
            </label>
            <div className="flex gap-2">
              <div className="relative w-32 shrink-0">
                <select
                  aria-label="Country dial code"
                  value={countryDialCode}
                  onChange={(e) => setCountryDialCode(e.target.value)}
                  className="w-full ps-3 pe-6 py-2.5 rounded-xl bg-neutral-100 dark:bg-neutral-800 border border-neutral-300 dark:border-neutral-700 text-neutral-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 appearance-none cursor-pointer"
                >
                  {PHONE_COUNTRIES.map((c) => (
                    <option key={`${c.code}-${c.dialCode}`} value={c.dialCode}>
                      {c.flag} {c.dialCode}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-neutral-400 absolute end-2 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
              <div className="relative flex-1">
                <Phone className="w-4 h-4 text-neutral-400 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="tel"
                  required
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                  placeholder="9876543210"
                  className="w-full ps-9 pe-3 py-2.5 rounded-xl bg-neutral-100 dark:bg-neutral-800 border border-neutral-300 dark:border-neutral-700 text-neutral-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>
            <p className="text-[11px] text-neutral-500 mt-1">
              Kept private on our servers for friend matching only and never visible on your profile.
            </p>
          </div>

          <div>
            <label className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300 mb-1.5">
              Age <span className="text-rose-500">*</span>
            </label>
            <input
              type="number"
              required
              min={1}
              max={120}
              value={age}
              onChange={(e) => setAge(e.target.value)}
              placeholder="18 or older"
              className="w-full py-2.5 px-3.5 rounded-xl bg-neutral-100 dark:bg-neutral-800 border border-neutral-300 dark:border-neutral-700 text-neutral-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            {age.trim() !== '' && Number.isFinite(Number(age)) && Number(age) < 18 && (
              <p className="text-xs text-rose-500 font-semibold mt-1">
                LiveConnect is only for people aged 18 and above
              </p>
            )}
          </div>

          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-neutral-100 dark:bg-neutral-800/80 border border-neutral-200 dark:border-neutral-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={ageConfirmed}
              onChange={(e) => setAgeConfirmed(e.target.checked)}
              className="mt-0.5 w-4 h-4 rounded accent-blue-600 cursor-pointer shrink-0"
            />
            <span className="text-xs font-medium text-neutral-800 dark:text-neutral-200">
              I confirm I am 18 or older
            </span>
          </label>

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-3 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold text-sm shadow-lg shadow-blue-600/20 transition-all cursor-pointer"
          >
            {submitting ? 'Saving...' : 'Continue to LiveConnect'}
          </button>
        </form>

        <button
          type="button"
          onClick={() => onSignOut()}
          className="w-full py-2 rounded-xl text-xs font-semibold text-neutral-500 hover:text-neutral-700 dark:hover:text-neutral-300 flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>Sign out</span>
        </button>
      </div>
    </div>
  );
};
