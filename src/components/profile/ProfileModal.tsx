import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  User,
  AtSign,
  FileText,
  Check,
  Sparkles,
  Globe,
  Calendar,
  ChevronDown,
  ShieldAlert,
  ShieldCheck,
  MessageSquare,
  Phone,
  Video,
  CheckCircle2,
  XCircle,
  Loader2,
  Users,
  UserCheck,
  Camera,
  Upload,
  Trash2,
  Flag,
  Lock,
  MoreVertical,
  QrCode,
  Share2,
} from 'lucide-react';
import { ShareProfileModal } from './ShareProfileModal';
import {
  fetchResolvedProfileForLink,
  getProfileShareUrl,
} from '@/src/lib/profileShare';
import { Profile, SelfProfileMeta, UserRelationStatus } from '@/src/types';
import { cn, formatJoinedYear } from '@/src/lib/utils';
import { checkUsernameAvailability } from '@/src/hooks/useAuth';
import { WORLD_COUNTRIES } from '@/src/lib/worldData';
import { PHONE_COUNTRIES, splitE164PhoneNumber } from '@/src/lib/phoneCountries';
import { FollowButton, FollowStatus } from './FollowButton';
import { FollowsListModal } from './FollowsListModal';
import {
  replaceProfilePictureInCloudinary,
  removeProfilePictureFromCloudinary,
  compressProfileImageIfNeeded,
} from '@/src/lib/cloudinaryClient';
import { UserAvatar } from '@/src/components/ui/UserAvatar';
import { VerifiedBadge } from '@/src/components/ui/VerifiedBadge';
import { validateTextAgainstBannedWords } from '@/src/lib/bannedWordsCheck';
import { useLanguage } from '@/src/lib/LanguageContext';

interface ProfileModalProps {
  isOpen: boolean;
  currentUser: Profile | null;
  viewingProfile?: Profile | null;
  selfMeta?: SelfProfileMeta | null;
  onClose: () => void;
  onUpdateProfile: (updates: Partial<Profile>) => Promise<any>;
  onUpdatePrivateDetails?: (details: {
    phoneNumber: string;
    countryDialCode: string;
    age: number;
  }) => Promise<any>;
  relationStatus?: UserRelationStatus;
  getFollowStatus?: (userId: string) => FollowStatus;
  onFollow?: (target: Profile | string) => Promise<boolean | void>;
  onUnfollow?: (target: Profile | string) => Promise<boolean | void>;
  onCancelRequest?: (target: Profile | string) => Promise<boolean | void>;
  fetchFollowers?: (userId: string) => Promise<Profile[]>;
  fetchFollowing?: (userId: string) => Promise<Profile[]>;
  followersCount?: number;
  followingCount?: number;
  onSelectUser?: (user: Profile) => void;
  onBlock?: (user: Profile) => Promise<boolean>;
  onUnblock?: (userId: string) => Promise<boolean>;
  onStartChat?: (userId: string, profile?: Profile) => void;
  onStartAudioCall?: (user: Profile) => void;
  onStartVideoCall?: (user: Profile) => void;
  onReportUser?: (user: Profile) => void;
  isUserOnline?: (profile?: Profile | null) => boolean;
  onOpenQrScanner?: () => void;
  onRefreshUserRelations?: (userId: string) => Promise<void> | void;
}

export const COUNTRIES = WORLD_COUNTRIES;


export const GENDER_OPTIONS = [
  { id: 'Male', label: 'Male', emoji: '👨' },
  { id: 'Female', label: 'Female', emoji: '👩' },
  { id: 'Non-Binary', label: 'Non-Binary', emoji: '🧑' },
  { id: 'Other', label: 'Other', emoji: '✨' },
  { id: 'Prefer not to say', label: 'Prefer not to say', emoji: '🔒' },
];

export const ProfileModal: React.FC<ProfileModalProps> = ({
  isOpen,
  currentUser,
  viewingProfile,
  selfMeta,
  onClose,
  onUpdateProfile,
  onUpdatePrivateDetails,
  relationStatus,
  getFollowStatus,
  onFollow,
  onUnfollow,
  onCancelRequest,
  fetchFollowers,
  fetchFollowing,
  followersCount,
  followingCount,
  onSelectUser,
  onBlock,
  onUnblock,
  onStartChat,
  onStartAudioCall,
  onStartVideoCall,
  onReportUser,
  isUserOnline,
  onOpenQrScanner,
  onRefreshUserRelations,
}) => {
  const { t } = useLanguage();
  const [freshViewingProfile, setFreshViewingProfile] = useState<Profile | null>(viewingProfile || null);
  useEffect(() => {
    setFreshViewingProfile(viewingProfile || null);
  }, [viewingProfile]);

  const targetUser = freshViewingProfile || currentUser;
  const isEditingSelf = Boolean(currentUser && (!viewingProfile || viewingProfile.id === currentUser.id));
  const isTargetOnline = isEditingSelf ? true : isUserOnline ? isUserOnline(targetUser) : Boolean(targetUser?.is_online);

  const [displayName, setDisplayName] = useState(currentUser?.display_name || '');
  const [username, setUsername] = useState(currentUser?.username || '');
  const [bio, setBio] = useState(currentUser?.bio || '');
  const [gender, setGender] = useState<string>(currentUser?.gender || '');
  const [country, setCountry] = useState<string>(currentUser?.country || '');
  const [avatarUrl, setAvatarUrl] = useState(currentUser?.avatar_url || '');
  const [phoneDialCode, setPhoneDialCode] = useState('+91');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [age, setAge] = useState('');
  const [usernameStatus, setUsernameStatus] = useState<
    'idle' | 'checking' | 'available' | 'taken' | 'invalid'
  >('idle');
  const [usernameFeedback, setUsernameFeedback] = useState<string>('');
  const checkTimerRef = useRef<any>(null);
  const [saving, setSaving] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [showBlockConfirm, setShowBlockConfirm] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);

  // Follows List Modal state
  const [showFollowsModal, setShowFollowsModal] = useState(false);
  const [followsListInitialTab, setFollowsListInitialTab] = useState<'followers' | 'following'>('followers');

  // Avatar upload state & handlers
  const avatarFileInputRef = useRef<HTMLInputElement>(null);
  const blobPreviewRef = useRef<string | null>(null);
  const [avatarUploading, setAvatarUploading] = useState(false);
  const [photoSaved, setPhotoSaved] = useState(false);

  // Ref to track modal open transitions
  const prevOpenRef = useRef(false);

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

  const handleAvatarFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const rawFile = e.target.files?.[0];
    if (!rawFile || !currentUser) return;
    e.target.value = '';

    setAvatarUploading(true);
    setErrorMessage(null);
    setPhotoSaved(false);

    const previousAvatarUrl = avatarUrl;
    let localPreviewUrl: string | null = null;

    try {
      const file = await compressProfileImageIfNeeded(rawFile);

      if (file.size > 1 * 1024 * 1024) {
        setErrorMessage('Profile picture size must be 1 MB or less.');
        setAvatarUploading(false);
        return;
      }

      // Instant local preview for zero-delay visual response
      revokeBlobPreview();
      localPreviewUrl = URL.createObjectURL(file);
      blobPreviewRef.current = localPreviewUrl;
      setAvatarUrl(localPreviewUrl);

      const newUrl = await replaceProfilePictureInCloudinary({
        file,
        userId: currentUser.id,
        oldCloudinaryPublicId: (currentUser as any).cloudinary_public_id || null,
        onUpdateProfile: async (updates) => {
          try {
            await onUpdateProfile(updates);
            return true;
          } catch {
            return false;
          }
        },
      });

      if (newUrl) {
        // Preload image so it switches seamlessly with zero visual flicker
        await new Promise((resolve) => {
          const img = new Image();
          img.onload = () => resolve(true);
          img.onerror = () => resolve(true);
          img.src = newUrl;
        });
        setAvatarUrl(newUrl);
        revokeBlobPreview();
      }

      setPhotoSaved(true);
      setTimeout(() => setPhotoSaved(false), 2000);
    } catch (err: any) {
      setAvatarUrl(previousAvatarUrl);
      revokeBlobPreview();
      setErrorMessage(err.message || 'Failed to upload profile picture.');
    } finally {
      setAvatarUploading(false);
    }
  };

  const handleRemoveAvatar = async () => {
    if (!currentUser) return;
    setAvatarUploading(true);
    setErrorMessage(null);
    setPhotoSaved(false);

    try {
      await removeProfilePictureFromCloudinary({
        userId: currentUser.id,
        cloudinaryPublicId: (currentUser as any).cloudinary_public_id || null,
        onUpdateProfile: async (updates) => {
          try {
            await onUpdateProfile(updates);
            return true;
          } catch {
            return false;
          }
        },
      });

      revokeBlobPreview();
      setAvatarUrl('');
      setPhotoSaved(true);
      setTimeout(() => setPhotoSaved(false), 2000);
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to remove profile picture.');
    } finally {
      setAvatarUploading(false);
    }
  };

  // Check username availability when user modifies username
  useEffect(() => {
    if (!isOpen || !isEditingSelf) {
      setUsernameStatus('idle');
      setUsernameFeedback('');
      return;
    }

    const clean = username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (!clean) {
      setUsernameStatus('idle');
      setUsernameFeedback('');
      return;
    }

    // If matches currentUser username, it is valid/current
    if (currentUser && clean === currentUser.username.toLowerCase()) {
      setUsernameStatus('available');
      setUsernameFeedback('Your current username');
      return;
    }

    if (clean.length < 3) {
      setUsernameStatus('invalid');
      setUsernameFeedback('Username must be at least 3 characters.');
      return;
    }

    setUsernameStatus('checking');
    setUsernameFeedback('Checking availability...');

    if (checkTimerRef.current) {
      clearTimeout(checkTimerRef.current);
    }

    checkTimerRef.current = setTimeout(async () => {
      try {
        const res = await checkUsernameAvailability(clean, currentUser?.id);
        if (res.available) {
          setUsernameStatus('available');
          setUsernameFeedback(`✓ @${clean} is available!`);
        } else {
          setUsernameStatus('taken');
          setUsernameFeedback(res.message || `✕ @${clean} is already taken.`);
        }
      } catch (err) {
        setUsernameStatus('available');
        setUsernameFeedback('');
      }
    }, 350);

    return () => {
      if (checkTimerRef.current) {
        clearTimeout(checkTimerRef.current);
      }
    };
  }, [username, isOpen, isEditingSelf, currentUser]);

  // Sync state ONLY when modal opens or target user ID changes
  useEffect(() => {
    if (currentUser && isEditingSelf && (isOpen && !prevOpenRef.current)) {
      setDisplayName(currentUser.display_name || '');
      setUsername(currentUser.username || '');
      setBio(currentUser.bio || '');
      setGender(currentUser.gender || '');
      setCountry(currentUser.country || '');
      setAvatarUrl(currentUser.avatar_url || '');
      const splitPhone = splitE164PhoneNumber(
        selfMeta?.phoneNumber || currentUser.phone_number,
        currentUser.country
      );
      setPhoneDialCode(splitPhone.dialCode);
      setPhoneNumber(splitPhone.localNumber);
      setAge(selfMeta?.age ? String(selfMeta.age) : '');
      setErrorMessage(null);
    }
    if (!isOpen) {
      setMenuOpen(false);
      setShowShareModal(false);
    }
    prevOpenRef.current = isOpen;
  }, [currentUser?.id, isEditingSelf, isOpen, selfMeta?.phoneNumber, selfMeta?.age]);

  useEffect(() => {
    if (!isOpen || isEditingSelf || !viewingProfile?.id) return;
    let cancelled = false;
    void fetchResolvedProfileForLink(viewingProfile.id, currentUser).then((res) => {
      if (!cancelled && res.available && res.profile) {
        setFreshViewingProfile((prev) =>
          prev && prev.id === res.profile!.id ? { ...prev, ...res.profile } : res.profile!
        );
      }
    });
    void onRefreshUserRelations?.(viewingProfile.id);
    const interval = setInterval(() => {
      if (!cancelled) {
        void onRefreshUserRelations?.(viewingProfile.id);
      }
    }, 4500);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [isOpen, isEditingSelf, viewingProfile?.id, currentUser, onRefreshUserRelations]);

  if (!isOpen || !targetUser) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isEditingSelf || avatarUploading) return;

    const cleanUsername = username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (cleanUsername.length < 3) {
      setErrorMessage('Username must be at least 3 characters (letters, numbers, or underscores).');
      return;
    }

    if (usernameStatus === 'taken') {
      setErrorMessage(`Username "@${cleanUsername}" is already taken by another user. Please choose a different username.`);
      return;
    }

    const phoneDigits = phoneNumber.replace(/\D/g, '');
    if (onUpdatePrivateDetails) {
      if (phoneDigits.length < 7 || phoneDigits.length > 15) {
        setErrorMessage('Please enter a valid phone number.');
        return;
      }
      const parsedAge = Number(age);
      if (!age.trim() || !Number.isFinite(parsedAge) || !Number.isInteger(parsedAge) || parsedAge < 1 || parsedAge > 120) {
        setErrorMessage('Please enter a valid age.');
        return;
      }
      if (parsedAge < 18) {
        setErrorMessage('LiveConnect is only for people aged 18 and above');
        return;
      }
    }

    setSaving(true);
    setErrorMessage(null);

    try {
      const wordCheck = await validateTextAgainstBannedWords(
        `${displayName.trim()} ${cleanUsername} ${bio.trim()}`
      );
      if (wordCheck.blocked) {
        setErrorMessage(wordCheck.errorMessage || 'Your profile text contains a restricted word.');
        setSaving(false);
        return;
      }

      if (onUpdatePrivateDetails) {
        const parsedAge = Number(age);
        const existingSplit = splitE164PhoneNumber(
          selfMeta?.phoneNumber || currentUser?.phone_number,
          currentUser?.country
        );
        const phoneChanged =
          phoneDialCode !== existingSplit.dialCode ||
          phoneDigits !== existingSplit.localNumber ||
          !selfMeta?.phoneNumber;
        const ageChanged = parsedAge !== Number(selfMeta?.age || 0);

        if (phoneChanged || ageChanged) {
          await onUpdatePrivateDetails({
            phoneNumber: phoneNumber.trim(),
            countryDialCode: phoneDialCode,
            age: parsedAge,
          });
        }
      }

      const safeAvatarUrl =
        avatarUrl && !avatarUrl.startsWith('blob:')
          ? avatarUrl
          : currentUser?.avatar_url || null;

      await onUpdateProfile({
        display_name: displayName.trim() || cleanUsername,
        username: cleanUsername,
        bio: bio.trim(),
        gender: gender || null,
        country: country || null,
        avatar_url: safeAvatarUrl,
      });
      setSavedSuccess(true);
      setTimeout(() => {
        setSavedSuccess(false);
        onClose();
      }, 700);
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to save changes. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const setRandomAvatar = () => {
    const name = encodeURIComponent(displayName || username || 'User');
    const randomBg = ['3b82f6', '8b5cf6', 'ec4899', '10b981', 'f59e0b', '6366f1'][
      Math.floor(Math.random() * 6)
    ];
    setAvatarUrl(`https://ui-avatars.com/api/?name=${name}&background=${randomBg}&color=fff&bold=true`);
  };

  const handleBlockToggle = async () => {
    if (!targetUser || actionLoading) return;
    setActionLoading(true);
    setErrorMessage(null);
    try {
      if (relationStatus?.isBlockedByMe) {
        const ok = onUnblock ? await onUnblock(targetUser.id) : true;
        if (ok === false) {
          setErrorMessage('Unable to unblock user right now. Please try again.');
        }
        setShowBlockConfirm(false);
      } else {
        const ok = onBlock ? await onBlock(targetUser) : true;
        if (ok === false) {
          setErrorMessage('Unable to block user right now. Please wait a moment and try again.');
        }
        setShowBlockConfirm(false);
      }
    } finally {
      setActionLoading(false);
    }
  };

  // Find country details if selected
  const selectedCountryObj = COUNTRIES.find((c) => c.name === (isEditingSelf ? country : targetUser.country));
  const selectedGenderObj = GENDER_OPTIONS.find((g) => g.id === (isEditingSelf ? gender : targetUser.gender));
  const viewerFollowStatus = targetUser ? getFollowStatus?.(targetUser.id) : undefined;
  const isViewerFollowingTarget =
    viewerFollowStatus === 'following' ||
    viewerFollowStatus === 'mutual' ||
    Boolean(relationStatus?.isFollowing);
  const isPrivateLocked = !isEditingSelf && Boolean(targetUser.is_private) && !isViewerFollowingTarget;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
      {isEditingSelf && (
        <input
          ref={avatarFileInputRef}
          type="file"
          accept="image/png, image/jpeg, image/webp, image/gif"
          className="hidden"
          onChange={handleAvatarFileChange}
        />
      )}
      <div className="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 w-full max-w-lg rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90dvh]">
        {/* Header */}
        <div className="flex items-center justify-between p-4 px-6 border-b border-neutral-200 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-800/40 relative">
          <h3 className="font-bold text-base text-neutral-900 dark:text-neutral-100 flex items-center gap-2">
            <User className="w-5 h-5 text-blue-600 dark:text-blue-400" />
            <span>
              {isEditingSelf
                ? t('title.editProfile', 'Edit Your Profile')
                : t('title.userProfile', 'User Profile')}
            </span>
          </h3>
          <div className="flex items-center gap-1.5">
            {isEditingSelf ? (
              <button
                type="button"
                onClick={() => setShowShareModal(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-neutral-100 hover:bg-neutral-200 dark:bg-neutral-800 dark:hover:bg-neutral-700 text-neutral-800 dark:text-neutral-100 border border-neutral-200 dark:border-neutral-700 text-xs font-semibold transition-colors cursor-pointer"
                title="Share Profile"
              >
                <QrCode className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>Share Profile</span>
              </button>
            ) : (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setMenuOpen((prev) => !prev)}
                  aria-label="Profile options"
                  className="p-1.5 rounded-xl hover:bg-neutral-200 dark:hover:bg-neutral-800 text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200 transition-colors cursor-pointer"
                >
                  <MoreVertical className="w-5 h-5" />
                </button>

                {menuOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-30"
                      onClick={() => setMenuOpen(false)}
                    />
                    <div className="absolute end-0 mt-1.5 w-48 rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-xl py-1.5 z-40">
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          setShowShareModal(true);
                        }}
                        className="w-full px-3.5 py-2.5 text-start text-xs font-semibold text-neutral-800 dark:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center gap-2.5 cursor-pointer"
                      >
                        <Share2 className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                        <span>Share Profile</span>
                      </button>

                      {onReportUser && (
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            onClose();
                            onReportUser(targetUser);
                          }}
                          className="w-full px-3.5 py-2.5 text-start text-xs font-semibold text-amber-600 dark:text-amber-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center gap-2.5 cursor-pointer"
                        >
                          <Flag className="w-4 h-4" />
                          <span>{t('action.reportUser', 'Report User')}</span>
                        </button>
                      )}

                      {(onBlock || onUnblock) && (
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            if (relationStatus?.isBlockedByMe) {
                              void handleBlockToggle();
                            } else {
                              setShowBlockConfirm(true);
                            }
                          }}
                          className="w-full px-3.5 py-2.5 text-start text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center gap-2.5 cursor-pointer"
                        >
                          {relationStatus?.isBlockedByMe ? (
                            <>
                              <ShieldCheck className="w-4 h-4" />
                              <span>{t('action.unblock', 'Unblock')}</span>
                            </>
                          ) : (
                            <>
                              <ShieldAlert className="w-4 h-4" />
                              <span>{t('action.block', 'Block')}</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}

            <button
              onClick={onClose}
              aria-label={t('action.close', 'Close')}
              className="p-1.5 rounded-xl hover:bg-neutral-200 dark:hover:bg-neutral-800 text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200 transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Content */}
        {!isEditingSelf && relationStatus?.isBlocked ? (
          <div className="p-8 text-center space-y-4">
            <div className="w-16 h-16 rounded-3xl bg-neutral-100 dark:bg-neutral-800 text-neutral-400 flex items-center justify-center mx-auto border border-neutral-200 dark:border-neutral-700">
              <User className="w-8 h-8" />
            </div>
            <div className="space-y-1.5">
              <h4 className="text-lg font-extrabold text-neutral-900 dark:text-neutral-100">
                {t('desc.noUsersFound', 'No user found')}
              </h4>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="px-6 py-2.5 text-xs font-semibold text-neutral-700 dark:text-neutral-200 bg-neutral-100 hover:bg-neutral-200 dark:bg-neutral-800 dark:hover:bg-neutral-700 rounded-2xl transition-colors cursor-pointer"
            >
              {t('action.close', 'Close')}
            </button>
          </div>
        ) : (
        <div className="p-6 overflow-y-auto space-y-5">
          {/* Avatar preview */}
          <div className="flex flex-col items-center">
            <div
              onClick={() => {
                if (isEditingSelf && !avatarUploading) {
                  avatarFileInputRef.current?.click();
                }
              }}
              className={cn('relative mb-3 group shrink-0 w-24 h-24 rounded-3xl overflow-hidden shadow-lg border-4 border-neutral-100 dark:border-neutral-800 bg-neutral-200 dark:bg-neutral-800', isEditingSelf && 'cursor-pointer')}
              title={isEditingSelf ? 'Click to change profile picture' : undefined}
            >
              <UserAvatar
                src={isEditingSelf ? avatarUrl : (targetUser.avatar_url as string)}
                name={targetUser.display_name}
                id={targetUser.id}
                className="w-full h-full rounded-2xl"
              />

              {/* Uploading Spinner Overlay */}
              {avatarUploading && (
                <div className="absolute inset-0 bg-black/70 backdrop-blur-xs flex flex-col items-center justify-center text-white z-20 transition-all">
                  <Loader2 className="w-7 h-7 animate-spin text-blue-400" />
                  <span className="text-[10px] font-bold text-neutral-200 mt-1">Uploading...</span>
                </div>
              )}

              {/* Camera Hover Overlay when editing self */}
              {isEditingSelf && !avatarUploading && !photoSaved && (
                <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white z-10">
                  <Camera className="w-6 h-6" />
                </div>
              )}

              {/* Saved Check Overlay */}
              {isEditingSelf && !avatarUploading && photoSaved && (
                <div className="absolute inset-0 bg-emerald-600/75 flex flex-col items-center justify-center text-white z-20">
                  <Check className="w-7 h-7" />
                  <span className="text-[10px] font-bold mt-0.5">Updated</span>
                </div>
              )}

              {/* Online Indicator */}
              <span
                className={cn(
                  'absolute bottom-1 right-1 w-4 h-4 rounded-full border-2 border-white dark:border-neutral-900 z-30',
                  isTargetOnline ? 'bg-emerald-500 shadow-sm' : 'bg-neutral-400'
                )}
                title={isTargetOnline ? t('status.online', 'Online') : t('status.offline', 'Offline')}
              />
            </div>

            <h4 className="font-bold text-lg text-neutral-900 dark:text-neutral-100 text-center flex items-center justify-center gap-1.5">
              <span>{isEditingSelf ? (displayName || t('auth.fullName', 'Display Name')) : targetUser.display_name}</span>
              {targetUser.is_verified && <VerifiedBadge size="md" />}
            </h4>
            <div className="flex items-center gap-2 justify-center">
              <p className="text-xs text-neutral-500 dark:text-neutral-400 font-mono">
                @{isEditingSelf ? (username || 'username') : targetUser.username}
              </p>
              {!isEditingSelf && (
                <span
                  className={cn(
                    'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold border',
                    isTargetOnline
                      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
                      : 'bg-neutral-500/10 text-neutral-500 dark:text-neutral-400 border-neutral-500/20'
                  )}
                >
                  <span className={cn('w-1.5 h-1.5 rounded-full', isTargetOnline ? 'bg-emerald-500 animate-pulse' : 'bg-neutral-400')} />
                  {isTargetOnline ? t('status.online', 'Online') : t('status.offline', 'Offline')}
                </span>
              )}
            </div>

            {/* Followers and Following Counters (hidden for non-followers on private accounts) */}
            {!isPrivateLocked && (
              <div className="flex items-center justify-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setFollowsListInitialTab('followers');
                    setShowFollowsModal(true);
                  }}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-2xl bg-neutral-100 dark:bg-neutral-800 hover:bg-blue-50 dark:hover:bg-blue-950/40 border border-neutral-200 dark:border-neutral-700 hover:border-blue-300 dark:hover:border-blue-800 transition-all cursor-pointer group"
                >
                  <Users className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                  <span className="text-xs font-bold text-neutral-900 dark:text-neutral-100">
                    {typeof followersCount === 'number' ? followersCount : (relationStatus?.followersCount ?? 0)}
                  </span>
                  <span className="text-[11px] text-neutral-500 group-hover:text-blue-600 dark:group-hover:text-blue-400">
                    {t('label.followers', 'Followers')}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setFollowsListInitialTab('following');
                    setShowFollowsModal(true);
                  }}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-2xl bg-neutral-100 dark:bg-neutral-800 hover:bg-blue-50 dark:hover:bg-blue-950/40 border border-neutral-200 dark:border-neutral-700 hover:border-blue-300 dark:hover:border-blue-800 transition-all cursor-pointer group"
                >
                  <UserCheck className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                  <span className="text-xs font-bold text-neutral-900 dark:text-neutral-100">
                    {typeof followingCount === 'number' ? followingCount : (relationStatus?.followingCount ?? 0)}
                  </span>
                  <span className="text-[11px] text-neutral-500 group-hover:text-blue-600 dark:group-hover:text-blue-400">
                    {t('label.following', 'Following')}
                  </span>
                </button>
              </div>
            )}

            {/* Follow / Requested / Follow Back / Following Button on other user's profile */}
            {!isEditingSelf && targetUser && getFollowStatus && onFollow && onUnfollow && (
              <div className="pt-2 flex justify-center">
                <FollowButton
                  currentUserId={currentUser?.id}
                  targetUser={targetUser}
                  followStatus={getFollowStatus(targetUser.id)}
                  onFollow={onFollow}
                  onUnfollow={onUnfollow}
                  onCancelRequest={onCancelRequest}
                  size="md"
                  className="w-full max-w-[200px]"
                />
              </div>
            )}

            {/* Blocked Badge if user is blocked */}
            {!isEditingSelf && relationStatus?.isBlocked && (
              <div className="mt-2 flex items-center gap-2">
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20">
                  <ShieldAlert className="w-3.5 h-3.5" />
                  <span>{t('action.blocked', 'Blocked')}</span>
                </span>
              </div>
            )}

            {isEditingSelf && (
              <div className="mt-3 flex items-center justify-center gap-2 flex-nowrap h-[38px]">
                <button
                  type="button"
                  disabled={avatarUploading}
                  onClick={() => avatarFileInputRef.current?.click()}
                  className="text-xs font-semibold text-blue-600 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-900/40 flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200/60 dark:border-blue-900/40 cursor-pointer transition-colors whitespace-nowrap disabled:opacity-50"
                >
                  {avatarUploading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <Upload className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>
                    {avatarUploading
                      ? t('action.saving', 'Saving...')
                      : avatarUrl
                      ? t('action.changePhoto', 'Change')
                      : t('action.uploadPhoto', 'Upload Photo')}
                  </span>
                </button>

                {avatarUrl && (
                  <button
                    type="button"
                    disabled={avatarUploading}
                    onClick={handleRemoveAvatar}
                    className="text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-900/40 flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200/60 dark:border-rose-900/40 cursor-pointer transition-colors whitespace-nowrap disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5 shrink-0" />
                    <span>{t('action.remove', 'Remove')}</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={avatarUploading}
                  onClick={setRandomAvatar}
                  className="text-xs font-semibold text-neutral-600 dark:text-neutral-400 hover:bg-neutral-200 dark:hover:bg-neutral-800 flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-neutral-100 dark:bg-neutral-800/80 border border-neutral-200/60 dark:border-neutral-700/60 cursor-pointer transition-colors whitespace-nowrap disabled:opacity-50"
                >
                  <Sparkles className="w-3.5 h-3.5 shrink-0" />
                  <span>{t('action.random', 'Random')}</span>
                </button>
              </div>
            )}

          </div>

          {errorMessage && (
            <div className="p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900/50 text-xs text-rose-600 dark:text-rose-400">
              {errorMessage}
            </div>
          )}

          {/* Form or View details */}
          {isEditingSelf ? (
            <form onSubmit={handleSubmit} className="space-y-4">
              {/* Display Name */}
              <div>
                <label className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300 mb-1.5">
                  {t('auth.fullName', 'Display Name')}
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-neutral-400 absolute start-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder={t('auth.fullName', 'Display Name')}
                    className="w-full ps-10 pe-3.5 py-2.5 text-base rounded-2xl border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>

              {/* Username (@username) */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300">
                    {t('auth.username', 'Unique Username')}
                  </label>
                  <span className="text-[10px] text-neutral-400 font-mono">
                    a-z, 0-9, _
                  </span>
                </div>
                <div className="relative">
                  <AtSign className="w-4 h-4 text-neutral-400 absolute start-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    required
                    value={username}
                    onChange={(e) =>
                      setUsername(
                        e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '')
                      )
                    }
                    placeholder={t('auth.username', 'Unique Username')}
                    className={cn(
                      'w-full ps-10 pe-10 py-2.5 text-sm rounded-2xl border bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white font-mono focus:outline-none focus:ring-2',
                      usernameStatus === 'available'
                        ? 'border-emerald-500/60 focus:ring-emerald-500'
                        : usernameStatus === 'taken'
                        ? 'border-red-500/60 focus:ring-red-500'
                        : 'border-neutral-300 dark:border-neutral-700 focus:ring-blue-500'
                    )}
                  />
                  {/* Status indicator icon */}
                  <div className="absolute end-3 top-1/2 -translate-y-1/2 pointer-events-none">
                    {usernameStatus === 'checking' && (
                      <Loader2 className="w-4 h-4 text-neutral-400 animate-spin" />
                    )}
                    {usernameStatus === 'available' && (
                      <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                    )}
                    {usernameStatus === 'taken' && (
                      <XCircle className="w-4 h-4 text-red-500" />
                    )}
                  </div>
                </div>
                {usernameFeedback && (
                  <p
                    className={cn(
                      'text-[11px] mt-1 ps-1 font-medium transition-all',
                      usernameStatus === 'available'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : usernameStatus === 'taken'
                        ? 'text-red-500 dark:text-red-400'
                        : 'text-neutral-400'
                    )}
                  >
                    {usernameFeedback}
                  </p>
                )}
                {username.trim().length >= 3 && (
                  <p className="text-[11px] mt-1 ps-1 font-mono text-neutral-400 dark:text-neutral-500 truncate">
                    {getProfileShareUrl({
                      username: username.trim().toLowerCase().replace(/[^a-z0-9_]/g, ''),
                      userId: currentUser?.id,
                    })}
                  </p>
                )}
              </div>

              {/* Gender & Country in 2-column grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                {/* Gender */}
                <div>
                  <label className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300 mb-1.5">
                    {t('auth.selectGender', 'Select Gender')}
                  </label>
                  <div className="relative">
                    <Users className="w-4 h-4 text-neutral-400 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <select
                      value={gender}
                      onChange={(e) => setGender(e.target.value)}
                      className="w-full ps-10 pe-8 py-2.5 text-sm rounded-2xl border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500 appearance-none cursor-pointer"
                    >
                      <option value="">{t('auth.selectGender', 'Select Gender')}</option>
                      {GENDER_OPTIONS.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.emoji} {g.label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 text-neutral-400 absolute end-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>

                {/* Country */}
                <div>
                  <label className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300 mb-1.5">
                    {t('auth.selectCountry', 'Select Country')}
                  </label>
                  <div className="relative">
                    <Globe className="w-4 h-4 text-neutral-400 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <select
                      value={country}
                      onChange={(e) => setCountry(e.target.value)}
                      className="w-full ps-10 pe-8 py-2.5 text-sm rounded-2xl border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500 appearance-none cursor-pointer"
                    >
                      <option value="">{t('auth.selectCountry', 'Select Country')}</option>
                      {COUNTRIES.map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.flag} {c.name}
                        </option>
                      ))}
                      <option value="Other">🌍 Other</option>
                    </select>
                    <ChevronDown className="w-4 h-4 text-neutral-400 absolute end-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>
              </div>

              {/* Private Phone Number & Age (Owner Edit Only) */}
              {onUpdatePrivateDetails && (
                <div className="p-3.5 rounded-2xl bg-neutral-50 dark:bg-neutral-800/50 border border-neutral-200 dark:border-neutral-800 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-neutral-700 dark:text-neutral-300 flex items-center gap-1.5">
                      <Lock className="w-3.5 h-3.5 text-blue-500" />
                      <span>Private Details (Only visible to you)</span>
                    </span>
                    <span className="text-[10px] text-neutral-400">1 number = 1 account</span>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300 mb-1.5">
                      Phone Number <span className="text-rose-500">*</span>
                    </label>
                    <div className="flex gap-2">
                      <div className="relative w-28 shrink-0">
                        <select
                          aria-label="Country dial code"
                          value={phoneDialCode}
                          onChange={(e) => setPhoneDialCode(e.target.value)}
                          className="w-full ps-3 pe-6 py-2.5 rounded-2xl border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 appearance-none cursor-pointer"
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
                        <Phone className="w-4 h-4 text-neutral-400 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="tel"
                          required
                          value={phoneNumber}
                          onChange={(e) => setPhoneNumber(e.target.value)}
                          placeholder="9876543210"
                          className="w-full ps-10 pe-3.5 py-2.5 text-sm rounded-2xl border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </div>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300 mb-1.5">
                      Age (18+) <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="number"
                      required
                      min={1}
                      max={120}
                      value={age}
                      onChange={(e) => setAge(e.target.value)}
                      placeholder="18 or older"
                      className="w-full px-3.5 py-2.5 text-sm rounded-2xl border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    {age.trim() !== '' && Number.isFinite(Number(age)) && Number(age) < 18 && (
                      <p className="text-xs text-rose-500 font-semibold mt-1">
                        LiveConnect is only for people aged 18 and above
                      </p>
                    )}
                  </div>
                </div>
              )}

              {/* Bio / Status */}
              <div>
                <label className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300 mb-1.5">
                  {t('auth.bio', 'Bio / Status')}
                </label>
                <div className="relative">
                  <FileText className="w-4 h-4 text-neutral-400 absolute start-3.5 top-3.5" />
                  <textarea
                    rows={3}
                    value={bio}
                    onChange={(e) => setBio(e.target.value)}
                    placeholder={t('auth.bio', 'Bio / Status')}
                    className="w-full ps-10 pe-3.5 py-2.5 text-base rounded-2xl border border-neutral-300 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none"
                  />
                </div>
              </div>

              {/* Modal Actions */}
              <div className="flex justify-end gap-2.5 pt-3 border-t border-neutral-200 dark:border-neutral-800">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2.5 text-xs font-semibold text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 rounded-2xl transition-colors cursor-pointer"
                >
                  {t('action.cancel', 'Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={saving || avatarUploading}
                  className="flex items-center justify-center gap-2 min-w-[126px] px-6 py-2.5 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 rounded-2xl shadow-md shadow-blue-500/20 transition-colors active:scale-95 disabled:opacity-50 cursor-pointer"
                >
                  {savedSuccess ? (
                    <>
                      <Check className="w-4 h-4" /> {t('action.saved', 'Saved!')}
                    </>
                  ) : saving ? (
                    t('action.saving', 'Saving...')
                  ) : (
                    t('action.saveChanges', 'Save Changes')
                  )}
                </button>
              </div>
            </form>
          ) : isPrivateLocked ? (
            <div className="space-y-4">
              <div className="p-5 rounded-2xl bg-neutral-100 dark:bg-neutral-800/60 border border-neutral-200 dark:border-neutral-700/60 text-center space-y-2">
                <div className="w-10 h-10 rounded-full bg-neutral-200 dark:bg-neutral-700 text-neutral-600 dark:text-neutral-300 flex items-center justify-center mx-auto">
                  <Lock className="w-5 h-5" />
                </div>
                <p className="text-sm font-bold text-neutral-900 dark:text-neutral-100">
                  This account is private
                </p>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  Follow this account to see their profile details and start chatting once you follow each other.
                </p>
              </div>
              <div className="pt-2 border-t border-neutral-200 dark:border-neutral-800 flex items-center justify-between">
                {showBlockConfirm ? (
                  <div className="w-full p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 space-y-3">
                    <div className="space-y-1">
                      <p className="text-xs font-bold text-rose-700 dark:text-rose-300">
                        {t('action.block', 'Block')} @{targetUser.username}?
                      </p>
                    </div>
                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setShowBlockConfirm(false)}
                        className="px-3.5 py-1.5 text-xs rounded-xl bg-neutral-200 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 font-medium cursor-pointer"
                      >
                        {t('action.cancel', 'Cancel')}
                      </button>
                      <button
                        type="button"
                        onClick={handleBlockToggle}
                        disabled={actionLoading}
                        className="px-4 py-1.5 text-xs rounded-xl bg-rose-600 text-white font-bold hover:bg-rose-700 shadow-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        {actionLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>{t('action.block', 'Block')}</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex items-center gap-4">
                      <button
                        type="button"
                        onClick={() => {
                          if (relationStatus?.isBlockedByMe) {
                            handleBlockToggle();
                          } else {
                            setShowBlockConfirm(true);
                          }
                        }}
                        className="text-xs font-semibold text-rose-600 dark:text-rose-400 hover:underline flex items-center gap-1.5 cursor-pointer"
                      >
                        {relationStatus?.isBlockedByMe ? (
                          <>
                            <ShieldCheck className="w-4 h-4" />
                            <span>{t('action.unblock', 'Unblock')}</span>
                          </>
                        ) : (
                          <>
                            <ShieldAlert className="w-4 h-4" />
                            <span>{t('action.block', 'Block')}</span>
                          </>
                        )}
                      </button>

                      {onReportUser && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onReportUser(targetUser);
                          }}
                          className="text-xs font-semibold text-amber-600 dark:text-amber-400 hover:underline flex items-center gap-1.5 cursor-pointer"
                        >
                          <Flag className="w-3.5 h-3.5" />
                          <span>{t('action.reportUser', 'Report User')}</span>
                        </button>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={onClose}
                      className="px-5 py-2 text-xs font-semibold text-neutral-700 dark:text-neutral-300 bg-neutral-100 hover:bg-neutral-200 dark:bg-neutral-800 dark:hover:bg-neutral-700 rounded-2xl transition-colors cursor-pointer"
                    >
                      {t('action.close', 'Close')}
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : (
            /* View-only mode for other users with Direct Message, Audio & Video Calls, and Block Actions */
            <div className="space-y-4">
              {/* Follow Status Notice */}
              {!relationStatus?.isBlocked && targetUser && !(() => {
                const fStatus = getFollowStatus?.(targetUser.id);
                const isF = fStatus === 'following' || fStatus === 'mutual' || Boolean(relationStatus?.isFollowing);
                const isFB = fStatus === 'followed_by' || fStatus === 'mutual' || Boolean(relationStatus?.isFollowedBy);
                const isMutual = fStatus === 'mutual' || Boolean(relationStatus?.isMutual) || (isF && isFB);
                return isMutual;
              })() && (
                <div className="p-3 rounded-2xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-700 dark:text-amber-300 text-center space-y-1">
                  <p className="font-bold flex items-center justify-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-amber-500" />
                    <span>{t('desc.mutualFollowRequired', 'Mutual follow required to call & chat')}</span>
                  </p>
                </div>
              )}

              {/* Direct Communication Buttons (Message, Audio Call, Video Call) */}
              <div className="grid grid-cols-3 gap-2.5">
                {(() => {
                  const isSelf = Boolean(currentUser?.id && targetUser?.id && currentUser.id === targetUser.id);
                  const fStatus = targetUser ? getFollowStatus?.(targetUser.id) : undefined;
                  const isF = fStatus === 'following' || fStatus === 'mutual' || Boolean(relationStatus?.isFollowing);
                  const isFB = fStatus === 'followed_by' || fStatus === 'mutual' || Boolean(relationStatus?.isFollowedBy);
                  const isMutual = isSelf || fStatus === 'mutual' || Boolean(relationStatus?.isMutual) || (isF && isFB);
                  const canCommunicate = !relationStatus?.isBlocked && isMutual;

                  return (
                    <>
                      {/* Direct Message Button */}
                      <button
                        onClick={() => {
                          if (onStartChat && targetUser && canCommunicate) {
                            onStartChat(targetUser.id, targetUser);
                            onClose();
                          }
                        }}
                        disabled={!canCommunicate}
                        className={cn(
                          'flex items-center justify-center gap-1.5 py-3 px-3 rounded-2xl text-xs font-bold transition-all',
                          canCommunicate
                            ? 'bg-blue-600 text-white hover:bg-blue-700 shadow-md shadow-blue-500/20 active:scale-95 cursor-pointer'
                            : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-400 dark:text-neutral-500 cursor-not-allowed opacity-60'
                        )}
                        title={
                          relationStatus?.isBlocked
                            ? t('action.blocked', 'Blocked')
                            : t('label.chat', 'Chat')
                        }
                      >
                        <MessageSquare className="w-4 h-4" />
                        <span>{t('label.chat', 'Chat')}</span>
                      </button>

                      {/* Direct Audio Call Button */}
                      <button
                        onClick={() => {
                          if (onStartAudioCall && targetUser && canCommunicate) {
                            onStartAudioCall(targetUser);
                            onClose();
                          }
                        }}
                        disabled={!canCommunicate}
                        className={cn(
                          'flex items-center justify-center gap-1.5 py-3 px-3 rounded-2xl text-xs font-bold transition-all',
                          canCommunicate
                            ? 'bg-emerald-600 text-white hover:bg-emerald-700 shadow-md shadow-emerald-500/20 active:scale-95 cursor-pointer'
                            : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-300 dark:text-neutral-600 cursor-not-allowed opacity-60'
                        )}
                        title={
                          relationStatus?.isBlocked
                            ? t('action.blocked', 'Blocked')
                            : t('action.audioCall', 'Audio Call')
                        }
                      >
                        <Phone className="w-4 h-4" />
                        <span>{t('action.audioCall', 'Audio Call')}</span>
                      </button>

                      {/* Direct Video Call Button */}
                      <button
                        onClick={() => {
                          if (onStartVideoCall && targetUser && canCommunicate) {
                            onStartVideoCall(targetUser);
                            onClose();
                          }
                        }}
                        disabled={!canCommunicate}
                        className={cn(
                          'flex items-center justify-center gap-1.5 py-3 px-3 rounded-2xl text-xs font-bold transition-all',
                          canCommunicate
                            ? 'bg-blue-600 text-white hover:bg-blue-700 shadow-md shadow-blue-500/20 active:scale-95 cursor-pointer'
                            : 'bg-neutral-100 dark:bg-neutral-800 text-neutral-300 dark:text-neutral-600 cursor-not-allowed opacity-60'
                        )}
                        title={
                          relationStatus?.isBlocked
                            ? t('action.blocked', 'Blocked')
                            : t('action.videoCall', 'Video Call')
                        }
                      >
                        <Video className="w-4 h-4" />
                        <span>{t('action.videoCall', 'Video Call')}</span>
                      </button>
                    </>
                  );
                })()}
              </div>

              {/* Gender & Country Badges */}
              {(targetUser.gender || targetUser.country) && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {targetUser.gender && (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 border border-neutral-200 dark:border-neutral-700">
                      <span>{selectedGenderObj?.emoji || '👤'}</span>
                      <span>{targetUser.gender}</span>
                    </span>
                  )}
                  {targetUser.country && (
                    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 border border-neutral-200 dark:border-neutral-700">
                      <span>{selectedCountryObj?.flag || '🌍'}</span>
                      <span>{targetUser.country}</span>
                    </span>
                  )}
                </div>
              )}

              {/* Bio details */}
              <div className="p-4 rounded-2xl bg-neutral-100 dark:bg-neutral-800/60 text-sm">
                <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mb-1 font-bold uppercase tracking-wider">
                  {t('auth.bio', 'Bio / Status')}
                </p>
                <p className="text-neutral-800 dark:text-neutral-200 leading-relaxed">
                  {targetUser.bio || 'Hey there! I am using LiveConnect.'}
                </p>
              </div>

              <div className="p-3.5 rounded-2xl bg-neutral-100 dark:bg-neutral-800/60 text-xs text-neutral-500 dark:text-neutral-400 flex items-center gap-2">
                <Calendar className="w-4 h-4 text-neutral-400" />
                <span>{t('status.joined', 'Joined')} {formatJoinedYear(targetUser.created_at)}</span>
              </div>

              {/* Block / Unblock Management */}
              <div className="pt-2 border-t border-neutral-200 dark:border-neutral-800 flex items-center justify-between">
                {showBlockConfirm ? (
                  <div className="w-full p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 space-y-3">
                    <div className="space-y-1">
                      <p className="text-xs font-bold text-rose-700 dark:text-rose-300">
                        {t('action.block', 'Block')} @{targetUser.username}?
                      </p>
                    </div>
                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setShowBlockConfirm(false)}
                        className="px-3.5 py-1.5 text-xs rounded-xl bg-neutral-200 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 font-medium cursor-pointer"
                      >
                        {t('action.cancel', 'Cancel')}
                      </button>
                      <button
                        type="button"
                        onClick={handleBlockToggle}
                        disabled={actionLoading}
                        className="px-4 py-1.5 text-xs rounded-xl bg-rose-600 text-white font-bold hover:bg-rose-700 shadow-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        {actionLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>{t('action.block', 'Block')}</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex items-center gap-4">
                      <button
                        type="button"
                        onClick={() => {
                          if (relationStatus?.isBlockedByMe) {
                            handleBlockToggle();
                          } else {
                            setShowBlockConfirm(true);
                          }
                        }}
                        className="text-xs font-semibold text-rose-600 dark:text-rose-400 hover:underline flex items-center gap-1.5 cursor-pointer"
                      >
                        {relationStatus?.isBlockedByMe ? (
                          <>
                            <ShieldCheck className="w-4 h-4" />
                            <span>{t('action.unblock', 'Unblock')}</span>
                          </>
                        ) : (
                          <>
                            <ShieldAlert className="w-4 h-4" />
                            <span>{t('action.block', 'Block')}</span>
                          </>
                        )}
                      </button>

                      {onReportUser && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onReportUser(targetUser);
                          }}
                          className="text-xs font-semibold text-amber-600 dark:text-amber-400 hover:underline flex items-center gap-1.5 cursor-pointer"
                        >
                          <Flag className="w-3.5 h-3.5" />
                          <span>{t('action.reportUser', 'Report User')}</span>
                        </button>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={onClose}
                      className="px-5 py-2 text-xs font-semibold text-neutral-700 dark:text-neutral-300 bg-neutral-100 hover:bg-neutral-200 dark:bg-neutral-800 dark:hover:bg-neutral-700 rounded-2xl transition-colors cursor-pointer"
                    >
                      {t('action.close', 'Close')}
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
        )}
      </div>

      {/* Follows List Modal for viewing followers / following */}
      {fetchFollowers && fetchFollowing && targetUser && (
        <FollowsListModal
          isOpen={showFollowsModal}
          onClose={() => setShowFollowsModal(false)}
          userId={targetUser.id}
          userDisplayName={targetUser.display_name}
          initialTab={followsListInitialTab}
          currentUserId={currentUser?.id}
          onSelectUser={(u) => {
            setShowFollowsModal(false);
            if (onSelectUser) {
              onSelectUser(u);
            }
          }}
          getFollowStatus={getFollowStatus}
          onFollow={onFollow}
          onUnfollow={onUnfollow}
          onCancelRequest={onCancelRequest}
          fetchFollowers={fetchFollowers}
          fetchFollowing={fetchFollowing}
          followersCount={typeof followersCount === 'number' ? followersCount : relationStatus?.followersCount}
          followingCount={typeof followingCount === 'number' ? followingCount : relationStatus?.followingCount}
        />
      )}
      {/* Reusable Share Profile + QR Modal (uses Screen A when viewing own profile) */}
      <ShareProfileModal
        isOpen={showShareModal}
        onClose={() => setShowShareModal(false)}
        userId={targetUser.id}
        username={targetUser.username}
        displayName={targetUser.display_name}
        avatarUrl={targetUser.avatar_url}
        isVerified={Boolean(targetUser.is_verified)}
        currentUserId={currentUser?.id}
        isOwnProfile={isEditingSelf}
        onScanQr={onOpenQrScanner}
      />
    </div>
  );
};
