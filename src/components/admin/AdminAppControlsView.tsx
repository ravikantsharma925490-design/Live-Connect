import React, { useCallback, useEffect, useState } from 'react';
import { Eye, EyeOff, Loader2, Palette, Plus, Save, Sparkles, Trash2 } from 'lucide-react';
import { adminApi } from '@/src/lib/admin/adminApi';
import {
  applyRuntimeChatThemes,
  CHAT_THEMES,
  ChatThemePatternKey,
  getChatThemeTilePreviewStyle,
  buildCustomChatThemeConfig,
} from '@/src/lib/chatThemes';
import { cn } from '@/src/lib/utils';

interface CustomThemeDraft {
  id: string;
  name: string;
  group: 'solid' | 'gradient' | 'pattern';
  primaryColor: string;
  secondaryColor: string;
  lightFeedBg: string;
  darkFeedBg: string;
  pattern: ChatThemePatternKey;
  forcesDarkFeed: boolean;
  enabled: boolean;
}

const PATTERN_OPTIONS: Array<{ value: ChatThemePatternKey; label: string }> = [
  { value: 'none', label: 'None' },
  { value: 'doodles', label: 'Doodles' },
  { value: 'stars_night', label: 'Stars' },
  { value: 'hearts', label: 'Hearts' },
  { value: 'flowers', label: 'Flowers' },
  { value: 'cricket', label: 'Cricket' },
  { value: 'paw_prints', label: 'Paw Prints' },
  { value: 'cat_faces', label: 'Cat Faces' },
];

export const AdminAppControlsView: React.FC = () => {
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const flash = (kind: 'ok' | 'err', text: string) => {
    setNotice({ kind, text });
    setTimeout(() => setNotice(null), 4000);
  };

  // ==================== APP UPDATE POPUP ====================
  const [updateLoading, setUpdateLoading] = useState(true);
  const [updateSaving, setUpdateSaving] = useState(false);
  const [updateCfg, setUpdateCfg] = useState({
    enabled: false,
    title: 'New Update Available',
    message: 'A newer version of LiveConnect is ready with performance improvements and bug fixes.',
    latestVersion: '1.0.0',
    forceUpdate: false,
    downloadUrl: '',
    buttonText: 'Update Now',
  });

  // ==================== CHAT THEMES MANAGER ====================
  const [themesLoading, setThemesLoading] = useState(true);
  const [themesSaving, setThemesSaving] = useState(false);
  const [customThemes, setCustomThemes] = useState<CustomThemeDraft[]>([]);
  const [disabledThemeIds, setDisabledThemeIds] = useState<string[]>([]);

  const [newName, setNewName] = useState('');
  const [newGroup, setNewGroup] = useState<'solid' | 'gradient' | 'pattern'>('solid');
  const [newPrimary, setNewPrimary] = useState('#2563EB');
  const [newSecondary, setNewSecondary] = useState('#7C3AED');
  const [newLightBg, setNewLightBg] = useState('#EFF6FF');
  const [newDarkBg, setNewDarkBg] = useState('#0F172A');
  const [newPattern, setNewPattern] = useState<ChatThemePatternKey>('hearts');

  const loadAll = useCallback(async () => {
    setUpdateLoading(true);
    setThemesLoading(true);
    try {
      const [uRes, tRes] = await Promise.all([
        adminApi.getAppUpdateConfig(),
        adminApi.getAdminChatThemes(),
      ]);
      if (uRes?.config) {
        setUpdateCfg({
          enabled: Boolean(uRes.config.enabled),
          title: uRes.config.title || 'New Update Available',
          message: uRes.config.message || '',
          latestVersion: uRes.config.latestVersion || '1.0.0',
          forceUpdate: Boolean(uRes.config.forceUpdate),
          downloadUrl: uRes.config.downloadUrl || '',
          buttonText: uRes.config.buttonText || 'Update Now',
        });
      }
      if (tRes) {
        setCustomThemes(
          (tRes.customThemes || []).map((item) => ({
            id: item.id,
            name: item.name,
            group: item.group || 'solid',
            primaryColor: item.primaryColor || '#2563EB',
            secondaryColor: item.secondaryColor || item.primaryColor || '#2563EB',
            lightFeedBg: item.lightFeedBg || '#F8FAFC',
            darkFeedBg: item.darkFeedBg || '#0F172A',
            pattern: (item.pattern as ChatThemePatternKey) || 'none',
            forcesDarkFeed: Boolean(item.forcesDarkFeed),
            enabled: item.enabled !== false,
          }))
        );
        setDisabledThemeIds(Array.isArray(tRes.disabledThemeIds) ? tRes.disabledThemeIds : []);
      }
    } catch (err: any) {
      flash('err', err?.message || 'Failed to load app controls.');
    } finally {
      setUpdateLoading(false);
      setThemesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSaveUpdatePopup = async (e: React.FormEvent) => {
    e.preventDefault();
    setUpdateSaving(true);
    try {
      const res = await adminApi.saveAppUpdateConfig(updateCfg);
      if (res.config) setUpdateCfg(res.config);
      flash('ok', res.config?.enabled ? 'App Update popup enabled.' : 'App Update popup disabled.');
    } catch (err: any) {
      flash('err', err?.message || 'Failed to save update popup config.');
    } finally {
      setUpdateSaving(false);
    }
  };

  const persistThemes = async (nextCustom: CustomThemeDraft[], nextDisabled: string[]) => {
    setThemesSaving(true);
    try {
      const res = await adminApi.saveAdminChatThemes({
        customThemes: nextCustom,
        disabledThemeIds: nextDisabled,
      });
      const savedCustom = (res.customThemes || nextCustom) as CustomThemeDraft[];
      const savedDisabled = res.disabledThemeIds || nextDisabled;
      setCustomThemes(savedCustom);
      setDisabledThemeIds(savedDisabled);
      applyRuntimeChatThemes({ customThemes: savedCustom, disabledThemeIds: savedDisabled });
      flash('ok', 'Chat themes saved and synced live.');
    } catch (err: any) {
      flash('err', err?.message || 'Failed to save chat themes.');
    } finally {
      setThemesSaving(false);
    }
  };

  const handleAddCustomTheme = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newName.trim();
    if (!cleanName) return;
    if (customThemes.length >= 30) {
      flash('err', 'Maximum 30 custom themes allowed.');
      return;
    }
    const slug = cleanName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 24);
    const id = `custom_${slug || 'theme'}_${Date.now().toString(36).slice(-4)}`;
    const nextItem: CustomThemeDraft = {
      id,
      name: cleanName.slice(0, 40),
      group: newGroup,
      primaryColor: newPrimary,
      secondaryColor: newGroup === 'gradient' ? newSecondary : newPrimary,
      lightFeedBg: newLightBg,
      darkFeedBg: newDarkBg,
      pattern: newGroup === 'pattern' ? newPattern : 'none',
      forcesDarkFeed: false,
      enabled: true,
    };
    const nextList = [...customThemes, nextItem];
    setNewName('');
    await persistThemes(nextList, disabledThemeIds);
  };

  const toggleBuiltInTheme = (themeId: string) => {
    if (themeId === 'default') return;
    const set = new Set(disabledThemeIds);
    if (set.has(themeId)) set.delete(themeId);
    else set.add(themeId);
    setDisabledThemeIds(Array.from(set));
  };

  const toggleCustomThemeEnabled = (id: string) => {
    setCustomThemes((prev) => prev.map((t) => (t.id === id ? { ...t, enabled: !t.enabled } : t)));
  };

  const deleteCustomTheme = (id: string) => {
    setCustomThemes((prev) => prev.filter((t) => t.id !== id));
  };

  const previewConfig = buildCustomChatThemeConfig({
    id: 'custom_preview_01',
    name: newName.trim() || 'Preview Theme',
    group: newGroup,
    primaryColor: newPrimary,
    secondaryColor: newGroup === 'gradient' ? newSecondary : newPrimary,
    lightFeedBg: newLightBg,
    darkFeedBg: newDarkBg,
    pattern: newGroup === 'pattern' ? newPattern : 'none',
  });

  return (
    <div className="space-y-6">
      {notice && (
        <div
          className={cn(
            'px-4 py-2.5 rounded-xl border text-xs font-semibold',
            notice.kind === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-300'
              : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300'
          )}
        >
          {notice.text}
        </div>
      )}

      {/* ==================== APP UPDATE POPUP ON/OFF ==================== */}
      <form
        onSubmit={handleSaveUpdatePopup}
        className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span>App Update Popup</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Turn the update notice popup ON or OFF for all users (never blocks /admin).
            </p>
          </div>
          <button
            type="button"
            disabled={updateLoading}
            onClick={() => setUpdateCfg((p) => ({ ...p, enabled: !p.enabled }))}
            className={cn(
              'w-12 h-6 rounded-full p-0.5 transition-colors flex items-center cursor-pointer',
              updateCfg.enabled ? 'bg-blue-600 justify-end' : 'bg-slate-300 dark:bg-slate-700 justify-start'
            )}
            aria-label="Toggle app update popup"
          >
            <span className="w-5 h-5 rounded-full bg-white shadow-xs" />
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Popup Title
            </label>
            <input
              type="text"
              maxLength={100}
              value={updateCfg.title}
              onChange={(e) => setUpdateCfg((p) => ({ ...p, title: e.target.value }))}
              className="w-full px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Latest Version
            </label>
            <input
              type="text"
              maxLength={40}
              value={updateCfg.latestVersion}
              onChange={(e) => setUpdateCfg((p) => ({ ...p, latestVersion: e.target.value }))}
              placeholder="e.g. 2.1.0"
              className="w-full px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs font-mono"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Message
            </label>
            <textarea
              rows={2}
              maxLength={600}
              value={updateCfg.message}
              onChange={(e) => setUpdateCfg((p) => ({ ...p, message: e.target.value }))}
              className="w-full px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs resize-none"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Download / Store URL (https://)
            </label>
            <input
              type="url"
              maxLength={500}
              value={updateCfg.downloadUrl}
              onChange={(e) => setUpdateCfg((p) => ({ ...p, downloadUrl: e.target.value }))}
              placeholder="https://play.google.com/store/apps/details?id=com.liveconnect.app"
              className="w-full px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Button Text
            </label>
            <input
              type="text"
              maxLength={40}
              value={updateCfg.buttonText}
              onChange={(e) => setUpdateCfg((p) => ({ ...p, buttonText: e.target.value }))}
              className="w-full px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={updateCfg.forceUpdate}
              onChange={(e) => setUpdateCfg((p) => ({ ...p, forceUpdate: e.target.checked }))}
              className="rounded border-slate-300 dark:border-slate-700 accent-rose-600"
            />
            <span>Force Update (hide &quot;Maybe Later&quot; close button)</span>
          </label>
          <button
            type="submit"
            disabled={updateSaving || updateLoading}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            {updateSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            <span>Save Update Popup</span>
          </button>
        </div>
      </form>

      {/* ==================== CHAT THEMES MANAGER ==================== */}
      <div className="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Palette className="w-4 h-4 text-purple-600 dark:text-purple-400" />
              <span>Chat Themes Manager</span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Create custom chat themes or turn built-in themes on/off for all users.
            </p>
          </div>
          <button
            type="button"
            disabled={themesSaving || themesLoading}
            onClick={() => void persistThemes(customThemes, disabledThemeIds)}
            className="px-4 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {themesSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            <span>Save Visibility Changes</span>
          </button>
        </div>

        {/* Add Custom Theme Form */}
        <form
          onSubmit={handleAddCustomTheme}
          className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-3"
        >
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
              Create Custom Theme
            </h3>
            {previewConfig && (
              <div
                className="w-28 h-8 rounded-lg border border-black/10 dark:border-white/15 flex items-center justify-end px-2"
                style={getChatThemeTilePreviewStyle(previewConfig, false)}
              >
                <span
                  className="px-2 py-0.5 rounded-md text-[10px] font-bold"
                  style={{
                    background: previewConfig.light.sentBubbleBg,
                    color: previewConfig.light.sentTextColor,
                  }}
                >
                  Hi!
                </span>
              </div>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Name</label>
              <input
                type="text"
                required
                maxLength={40}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g. Royal Gold"
                className="w-full px-3 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Type</label>
              <select
                value={newGroup}
                onChange={(e) => setNewGroup(e.target.value as 'solid' | 'gradient' | 'pattern')}
                className="w-full px-2.5 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs"
              >
                <option value="solid">Solid</option>
                <option value="gradient">Gradient</option>
                <option value="pattern">Pattern</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Bubble Color</label>
              <input
                type="color"
                value={newPrimary}
                onChange={(e) => setNewPrimary(e.target.value)}
                className="w-full h-9 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 cursor-pointer"
              />
            </div>
            {newGroup === 'gradient' ? (
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Second Color</label>
                <input
                  type="color"
                  value={newSecondary}
                  onChange={(e) => setNewSecondary(e.target.value)}
                  className="w-full h-9 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 cursor-pointer"
                />
              </div>
            ) : newGroup === 'pattern' ? (
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Pattern</label>
                <select
                  value={newPattern}
                  onChange={(e) => setNewPattern(e.target.value as ChatThemePatternKey)}
                  className="w-full px-2.5 py-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs"
                >
                  {PATTERN_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Light Feed BG</label>
                <input
                  type="color"
                  value={newLightBg}
                  onChange={(e) => setNewLightBg(e.target.value)}
                  className="w-full h-9 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 cursor-pointer"
                />
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 text-[11px] text-slate-500">
              <label className="inline-flex items-center gap-1.5">
                <span>Light BG</span>
                <input
                  type="color"
                  value={newLightBg}
                  onChange={(e) => setNewLightBg(e.target.value)}
                  className="w-6 h-6 rounded cursor-pointer border border-slate-300"
                />
              </label>
              <label className="inline-flex items-center gap-1.5">
                <span>Dark BG</span>
                <input
                  type="color"
                  value={newDarkBg}
                  onChange={(e) => setNewDarkBg(e.target.value)}
                  className="w-6 h-6 rounded cursor-pointer border border-slate-300"
                />
              </label>
            </div>
            <button
              type="submit"
              disabled={themesSaving || !newName.trim()}
              className="px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Theme</span>
            </button>
          </div>
        </form>

        {/* Custom Themes List */}
        <div className="space-y-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Custom Themes ({customThemes.length})
          </h3>
          {customThemes.length === 0 ? (
            <p className="text-xs text-slate-400">No custom themes added yet.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {customThemes.map((t) => {
                const cfg = buildCustomChatThemeConfig(t);
                return (
                  <div
                    key={t.id}
                    className={cn(
                      'p-3 rounded-xl border flex items-center justify-between gap-2',
                      t.enabled
                        ? 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
                        : 'border-slate-200/60 dark:border-slate-800/60 bg-slate-50 dark:bg-slate-950/50 opacity-65'
                    )}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="w-8 h-8 rounded-lg border border-black/10 shrink-0"
                        style={cfg ? { background: cfg.swatchBackground } : { background: t.primaryColor }}
                      />
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                          {t.name}
                        </p>
                        <p className="text-[10px] text-slate-400 capitalize">{t.group}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => toggleCustomThemeEnabled(t.id)}
                        className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 cursor-pointer"
                        title={t.enabled ? 'Disable theme' : 'Enable theme'}
                      >
                        {t.enabled ? <Eye className="w-3.5 h-3.5 text-emerald-600" /> : <EyeOff className="w-3.5 h-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteCustomTheme(t.id)}
                        className="p-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-500 cursor-pointer"
                        title="Delete custom theme"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Built-in Themes Visibility Toggle */}
        <div className="space-y-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Built-in Themes ({CHAT_THEMES.length})
          </h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
            {CHAT_THEMES.map((t) => {
              const isDisabled = disabledThemeIds.includes(t.id);
              const isDefault = t.id === 'default';
              return (
                <button
                  key={t.id}
                  type="button"
                  disabled={isDefault}
                  onClick={() => toggleBuiltInTheme(t.id)}
                  className={cn(
                    'p-2.5 rounded-xl border text-left flex items-center justify-between gap-2 transition-colors',
                    isDefault
                      ? 'border-slate-200 dark:border-slate-800 opacity-80 cursor-default'
                      : isDisabled
                        ? 'border-slate-200/70 dark:border-slate-800/70 bg-slate-50 dark:bg-slate-950/50 opacity-55 cursor-pointer'
                        : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer'
                  )}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-5 h-5 rounded-md border border-black/10 shrink-0"
                      style={{ background: t.swatchBackground }}
                    />
                    <span className="text-[11px] font-semibold text-slate-800 dark:text-slate-200 truncate">
                      {t.name}
                    </span>
                  </div>
                  {!isDefault && (
                    isDisabled ? (
                      <EyeOff className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    ) : (
                      <Eye className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    )
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
