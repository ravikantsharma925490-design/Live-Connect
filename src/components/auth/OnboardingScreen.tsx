import React, { useState, useEffect, useRef } from 'react';
import { WORLD_COUNTRIES } from '@/src/lib/worldData';
import { checkUsernameAvailability } from '@/src/hooks/useAuth';
import { User, CheckCircle2, AlertCircle, Camera, Sparkles, Globe, ChevronDown, Upload, Trash2, Loader2, Phone, ShieldCheck } from 'lucide-react';
import { uploadMediaToCloudinary, compressProfileImageIfNeeded } from '@/src/lib/cloudinaryClient';
import { useLanguage } from '@/src/lib/LanguageContext';
import { validateTextAgainstBannedWords } from '@/src/lib/bannedWordsCheck';
import { PHONE_COUNTRIES } from '@/src/lib/phoneCountries';
import { resolveServerUrl } from '@/src/lib/apiBaseUrl';

interface OnboardingScreenProps {
  prefillName?: string;
  prefillAvatar?: string;
  prefillEmail?: string;
  onComplete: (details: {
    username: string;
    displayName: string;
    country?: string;
    bio?: string;
    gender: string;
    avatarUrl?: string;
    phoneNumber: string;
    countryDialCode: string;
    age: number;
    ageConfirmed: boolean;
  }) => Promise<void>;
}

export function OnboardingScreen({
  prefillName = '',
  prefillAvatar = '',
  prefillEmail = '',
  onComplete,
}: OnboardingScreenProps) {
  const { t } = useLanguage();
  const [displayName, setDisplayName] = useState(prefillName);
  const [username, setUsername] = useState(() => {
    if (prefillEmail) {
      return prefillEmail.split('@')[0].toLowerCase().replace(/[^a-z0-9_]/g, '');
    }
    if (prefillName) {
      return prefillName.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
    }
    return '';
  });
  const [avatarUrl, setAvatarUrl] = useState(prefillAvatar);
  const [country, setCountry] = useState('India');
  const [countryDialCode, setCountryDialCode] = useState('+91');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [age, setAge] = useState('');
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [bio, setBio] = useState('Hey there! I am using LiveConnect.');
  const [gender, setGender] = useState('');
  const [usernameError, setUsernameError] = useState<string | null>(null);
  const [usernameAvailable, setUsernameAvailable] = useState<boolean | null>(null);
  const [checkingUsername, setCheckingUsername] = useState(false);
  const [loading, setLoading] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const blobPreviewRef = useRef<string | null>(null);

  const revokeBlobPreview = () => {
    if (blobPreviewRef.current) {
      URL.revokeObjectURL(blobPreviewRef.current);
      blobPreviewRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      revokeBlobPreview();
    };
  }, []);

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const rawFile = e.target.files?.[0];
    if (!rawFile) return;
    e.target.value = '';

    setUploadingPhoto(true);
    setError(null);

    const previousAvatarUrl = avatarUrl;

    try {
      const file = await compressProfileImageIfNeeded(rawFile);

      if (file.size > 1 * 1024 * 1024) {
        setError('Profile picture size must be 1 MB or less.');
        setUploadingPhoto(false);
        return;
      }

      revokeBlobPreview();
      const localPreviewUrl = URL.createObjectURL(file);
      blobPreviewRef.current = localPreviewUrl;
      setAvatarUrl(localPreviewUrl);

      const res = await uploadMediaToCloudinary({
        fileOrBlob: file,
        category: 'profile',
        userId: prefillEmail || username || 'onboarding',
        fileName: file.name,
        mimeType: file.type || 'image/jpeg',
      });

      if (res?.url) {
        await new Promise((resolve) => {
          const img = new Image();
          img.onload = () => resolve(true);
          img.onerror = () => resolve(true);
          img.src = res.url;
        });
        setAvatarUrl(res.url);
        revokeBlobPreview();
      } else {
        throw new Error('Failed to get uploaded photo URL.');
      }
    } catch (err: any) {
      setAvatarUrl(previousAvatarUrl);
      revokeBlobPreview();
      setError(err.message || 'Failed to upload profile photo.');
    } finally {
      setUploadingPhoto(false);
    }
  };

  // Sync prefill values if they arrive asynchronously
  useEffect(() => {
    if (prefillName && !displayName) {
      setDisplayName(prefillName);
    }
    if (prefillAvatar && !avatarUrl) {
      setAvatarUrl(prefillAvatar);
    }
  }, [prefillName, prefillAvatar]);

  // Check username availability when typing
  useEffect(() => {
    const clean = username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (!clean || clean.length < 3) {
      setUsernameAvailable(null);
      setUsernameError(clean ? 'Username must be at least 3 characters.' : null);
      return;
    }

    setCheckingUsername(true);
    setUsernameError(null);

    const timer = setTimeout(async () => {
      try {
        const check = await checkUsernameAvailability(clean);
        if (check.available) {
          setUsernameAvailable(true);
          setUsernameError(null);
        } else {
          setUsernameAvailable(false);
          setUsernameError(check.message || 'Username is already taken.');
        }
      } catch (e) {
        setUsernameAvailable(null);
      } finally {
        setCheckingUsername(false);
      }
    }, 400);

    return () => clearTimeout(timer);
  }, [username]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setUsernameError(null);

    if (!displayName.trim()) {
      setError('Display Name is required.');
      return;
    }

    const cleanUser = username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (!cleanUser || cleanUser.length < 3) {
      setUsernameError('Username must be at least 3 characters (letters, numbers, _).');
      return;
    }

    if (!gender) {
      setError('Gender is required. Please select your gender.');
      return;
    }

    if (!country) {
      setError('Country is required. Please select your country.');
      return;
    }

    const phoneDigits = phoneNumber.replace(/\D/g, '');
    if (phoneDigits.length < 7 || phoneDigits.length > 15) {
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

    setLoading(true);
    try {
      const wordCheck = await validateTextAgainstBannedWords(`${displayName.trim()} ${cleanUser} ${bio.trim()}`);
      if (wordCheck.blocked) {
        setError(wordCheck.errorMessage || 'One of your fields contains a restricted word.');
        setLoading(false);
        return;
      }
      const check = await checkUsernameAvailability(cleanUser);
      if (!check.available) {
        setUsernameError(check.message || 'Username is already taken.');
        setLoading(false);
        return;
      }

      await onComplete({
        username: cleanUser,
        displayName: displayName.trim(),
        country,
        bio: bio.trim(),
        gender,
        avatarUrl: avatarUrl.trim() || undefined,
        phoneNumber: phoneNumber.trim(),
        countryDialCode,
        age: parsedAge,
        ageConfirmed: true,
      });
    } catch (err: any) {
      setError(err.message || 'Something went wrong while saving your profile. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen-safe w-full flex items-center justify-center p-4 bg-neutral-950 text-white relative overflow-y-auto">
      {/* Glow Effects */}
      <div className="absolute -top-40 -left-40 w-96 h-96 bg-blue-600/15 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute -bottom-40 -right-40 w-96 h-96 bg-indigo-600/15 rounded-full blur-3xl pointer-events-none" />

      <div className="w-full max-w-lg p-8 md:p-10 rounded-3xl bg-neutral-900/95 border border-neutral-800 shadow-2xl backdrop-blur-xl relative z-10 space-y-6">
        {/* Header */}
        <div className="text-center space-y-2">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-blue-500/10 border border-blue-500/20 text-blue-400 text-xs font-semibold">
            <Sparkles className="w-3.5 h-3.5" />
            <span>Profile Setup</span>
          </div>
          <h1 className="text-2xl font-extrabold tracking-tight text-white">
            Set Up Your Profile
          </h1>
          <p className="text-xs text-neutral-400 font-medium">
            Please complete required details before continuing to LiveConnect.
          </p>
        </div>

        {/* Profile Photo Preview & Upload */}
        <div className="flex flex-col items-center justify-center space-y-3">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png, image/jpeg, image/webp, image/gif"
            onChange={handlePhotoUpload}
            className="hidden"
          />

          <div
            onClick={() => {
              if (!uploadingPhoto) fileInputRef.current?.click();
            }}
            className="relative group cursor-pointer shrink-0 w-24 h-24 rounded-2xl overflow-hidden bg-neutral-800 border-2 border-blue-500/50 shadow-lg shadow-blue-500/10 group-hover:border-blue-400 transition-all"
            title="Click to upload profile photo"
          >
            {avatarUrl ? (
              <img
                src={resolveServerUrl(avatarUrl)}
                alt="Profile Photo"
                className="w-full h-full object-cover"
                onError={() => setAvatarUrl('')}
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center">
                <User className="w-10 h-10 text-neutral-400" />
              </div>
            )}

            {/* Uploading Spinner Overlay */}
            {uploadingPhoto && (
              <div className="absolute inset-0 bg-black/70 backdrop-blur-xs flex flex-col items-center justify-center text-white z-20 transition-all">
                <Loader2 className="w-7 h-7 animate-spin text-blue-400" />
                <span className="text-[10px] font-bold text-neutral-200 mt-1">Uploading...</span>
              </div>
            )}

            {/* Camera Overlay Badge */}
            {!uploadingPhoto && (
              <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white z-10">
                <Camera className="w-6 h-6" />
              </div>
            )}

            {prefillAvatar && avatarUrl === prefillAvatar && !uploadingPhoto && (
              <div className="absolute bottom-1 end-1 bg-blue-600 text-[10px] font-bold px-2 py-0.5 rounded-full text-white shadow border border-blue-400/40 z-30">
                Google
              </div>
            )}
          </div>

          <div className="flex items-center justify-center gap-2 flex-nowrap h-[34px]">
            <button
              type="button"
              disabled={uploadingPhoto}
              onClick={() => fileInputRef.current?.click()}
              className="px-3.5 py-1.5 rounded-xl bg-blue-600/20 hover:bg-blue-600/30 text-blue-400 border border-blue-500/30 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
            >
              {uploadingPhoto ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              ) : (
                <Upload className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{uploadingPhoto ? 'Uploading...' : avatarUrl ? t('action.changePhoto') : t('action.uploadPhoto')}</span>
            </button>

            {avatarUrl && (
              <button
                type="button"
                disabled={uploadingPhoto}
                onClick={() => {
                  revokeBlobPreview();
                  setAvatarUrl('');
                }}
                className="px-3.5 py-1.5 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/30 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                <span>{t('action.remove')}</span>
              </button>
            )}
          </div>

          <p className="text-[11px] text-neutral-400 font-medium text-center">
            {uploadingPhoto
              ? 'Uploading profile photo...'
              : avatarUrl
              ? prefillAvatar && avatarUrl === prefillAvatar
                ? 'Photo imported from Google account (click to change)'
                : 'Custom profile photo selected'
              : 'Upload custom photo or continue with default'}
          </p>
        </div>

        {error && (
          <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs leading-relaxed animate-in fade-in flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Display Name (Required) */}
          <div>
            <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
              {t('auth.fullName')} <span className="text-red-400">*</span>
            </label>
            <input
              type="text"
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="e.g. Rahul Sharma"
              className="w-full py-2.5 px-3.5 rounded-xl bg-neutral-800/80 border border-neutral-700 text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all"
            />
            <p className="text-[11px] text-neutral-500 mt-1">
              Your public name visible to other users on LiveConnect.
            </p>
          </div>

          {/* Username (Required & Unique) */}
          <div>
            <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
              {t('auth.username')} <span className="text-red-400">*</span>
            </label>
            <div className="relative">
              <span className="absolute start-3.5 top-1/2 -translate-y-1/2 text-neutral-500 font-bold text-sm">
                @
              </span>
              <input
                type="text"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                placeholder="rahul_sharma"
                className="w-full ps-8 pe-10 py-2.5 rounded-xl bg-neutral-800/80 border border-neutral-700 text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all font-mono"
              />
              {checkingUsername && (
                <div className="absolute end-3.5 top-1/2 -translate-y-1/2 w-4 h-4 border-2 border-neutral-400/30 border-t-neutral-200 rounded-full animate-spin" />
              )}
              {!checkingUsername && usernameAvailable === true && (
                <CheckCircle2 className="absolute end-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-emerald-400" />
              )}
              {!checkingUsername && usernameAvailable === false && (
                <AlertCircle className="absolute end-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-red-400" />
              )}
            </div>
            {usernameError ? (
              <p className="text-xs text-red-400 font-medium mt-1">{usernameError}</p>
            ) : usernameAvailable === true ? (
              <p className="text-xs text-emerald-400 font-medium mt-1">Username is available!</p>
            ) : (
              <p className="text-[11px] text-neutral-500 mt-1">
                Unique handler ID (letters, numbers, underscores only).
              </p>
            )}
          </div>

          {/* Gender (Required) */}
          <div>
            <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
              {t('auth.selectGender')} <span className="text-red-400">*</span>
            </label>
            <select
              required
              value={gender}
              onChange={(e) => setGender(e.target.value)}
              className="w-full py-2.5 px-3.5 rounded-xl bg-neutral-800/80 border border-neutral-700 text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all cursor-pointer"
            >
              <option value="" disabled>
                -- {t('auth.selectGender')} --
              </option>
              <option value="male">Male</option>
              <option value="female">Female</option>
              <option value="other">Other</option>
            </select>
          </div>

          {/* Bio (Optional) */}
          <div>
            <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
              {t('auth.bio')} <span className="text-neutral-500 font-normal">(Optional)</span>
            </label>
            <textarea
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder="Tell others a bit about yourself..."
              rows={2}
              className="w-full py-2.5 px-3.5 rounded-xl bg-neutral-800/80 border border-neutral-700 text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all resize-none"
            />
          </div>

          {/* Country */}
          <div>
            <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
              {t('auth.selectCountry')} <span className="text-red-400">*</span>
            </label>
            <div className="relative">
              <Globe className="w-4 h-4 text-neutral-400 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <select
                required
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                className="w-full ps-10 pe-8 py-2.5 rounded-xl bg-neutral-800/80 border border-neutral-700 text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all appearance-none cursor-pointer"
              >
                <option value="">{t('auth.selectCountry')}</option>
                {WORLD_COUNTRIES.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.flag} {c.name}
                  </option>
                ))}
                <option value="Other">🌍 Other</option>
              </select>
              <ChevronDown className="w-4 h-4 text-neutral-400 absolute end-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
          </div>

          {/* Phone Number (Required, Private) */}
          <div>
            <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
              Phone Number <span className="text-red-400">*</span>
            </label>
            <div className="flex gap-2">
              <div className="relative w-36 shrink-0">
                <select
                  aria-label="Country dial code"
                  value={countryDialCode}
                  onChange={(e) => setCountryDialCode(e.target.value)}
                  className="w-full ps-3 pe-7 py-2.5 rounded-xl bg-neutral-800/80 border border-neutral-700 text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 appearance-none cursor-pointer"
                >
                  {PHONE_COUNTRIES.map((c) => (
                    <option key={`${c.code}-${c.dialCode}`} value={c.dialCode}>
                      {c.flag} {c.dialCode}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-neutral-400 absolute end-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
              <div className="relative flex-1">
                <Phone className="w-4 h-4 text-neutral-400 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="tel"
                  required
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                  placeholder="9876543210"
                  className="w-full ps-10 pe-3.5 py-2.5 rounded-xl bg-neutral-800/80 border border-neutral-700 text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>
            <p className="text-[11px] text-neutral-500 mt-1">
              Stored privately for friend matching only. Never shown publicly on your profile.
            </p>
          </div>

          {/* Age (Required, Minimum 18) */}
          <div>
            <label className="block text-xs font-semibold text-neutral-300 mb-1.5">
              Age <span className="text-red-400">*</span>
            </label>
            <input
              type="number"
              required
              min={1}
              max={120}
              value={age}
              onChange={(e) => setAge(e.target.value)}
              placeholder="18 or older"
              className="w-full py-2.5 px-3.5 rounded-xl bg-neutral-800/80 border border-neutral-700 text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            {age.trim() !== '' && Number.isFinite(Number(age)) && Number(age) < 18 ? (
              <p className="text-xs text-red-400 font-semibold mt-1">
                LiveConnect is only for people aged 18 and above
              </p>
            ) : (
              <p className="text-[11px] text-neutral-500 mt-1">
                Kept private and never shown to other users.
              </p>
            )}
          </div>

          {/* 18+ Confirmation */}
          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-neutral-800/60 border border-neutral-700/80 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={ageConfirmed}
              onChange={(e) => setAgeConfirmed(e.target.checked)}
              className="mt-0.5 w-4 h-4 rounded accent-blue-500 cursor-pointer shrink-0"
            />
            <span className="text-xs text-neutral-200 font-medium flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-blue-400 shrink-0" />
              <span>I confirm I am 18 or older</span>
            </span>
          </label>

          {/* Submit / Continue Button */}
          <button
            type="submit"
            disabled={loading || uploadingPhoto || checkingUsername || usernameAvailable === false}
            className="w-full py-3.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-bold text-sm shadow-lg shadow-blue-600/25 transition-all cursor-pointer hover:scale-[1.01] active:scale-[0.99] mt-2"
          >
            {loading ? (
              <div className="flex items-center justify-center gap-2">
                <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                <span>Saving Profile...</span>
              </div>
            ) : (
              'Save Profile & Continue'
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
