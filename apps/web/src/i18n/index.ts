import { useMemo } from "react";
import { createInstance, type i18n as I18n } from "i18next";
import { initReactI18next, useTranslation as useReactTranslation } from "react-i18next";

import { uiLocalizationResources } from "@synara/shared/uiLocalizationResources";
import { UI_LOCALES, isUiMessageKey, type UiLanguagePreference } from "@synara/shared/uiLocale";
import { APP_SETTINGS_STORAGE_KEY } from "../appSettingsStorage";
import { readEmbedMode } from "../embedMode";
import { LOCAL_STORAGE_CHANGE_EVENT, type LocalStorageChangeDetail } from "../localStorageChange";
import { registerBootTranslator } from "./bootTranslator";
import {
  loadUiCatalog,
  readLanguagePreference,
  resolveFormatLocale,
  resolvePreferredLocale,
} from "./locale";
import latticeZhOverrides from "./latticeZhOverrides.json";

// Lattice's embedded panel reads in the language of Lattice's handshake (`?locale=`),
// whatever the OS or the Language setting says. A change there loads a new frame.
function hostLocale(): (typeof UI_LOCALES)[number] | null {
  try {
    return readEmbedMode()?.locale ?? null;
  } catch {
    // Storage access can fail before the handshake exists.
    return null;
  }
}

export const i18n: I18n = createInstance();
void i18n.use(initReactI18next).init({
  lng: hostLocale() ?? "en",
  fallbackLng: "en",
  supportedLngs: [...UI_LOCALES],
  resources: uiLocalizationResources,
  ns: Object.keys(uiLocalizationResources.en),
  defaultNS: "common",
  initAsync: false,
  keySeparator: false,
  nsSeparator: ":",
  interpolation: { escapeValue: false },
  react: { useSuspense: false, transSupportBasicHtmlNodes: false },
});

// Lattice keeps its own wording where the Chinese catalogs contradict Lattice's terminology
// (PR, AI/助手, 工作树, Skills) or the meaning in context. See latticeZhOverrides.json.
for (const [namespace, entries] of Object.entries(latticeZhOverrides)) {
  i18n.addResourceBundle("zh-CN", namespace, entries, true, true);
}

/** Switches the runtime language directly (tests); "system" reads English. */
export function setLanguagePreference(locale: "system" | (typeof UI_LOCALES)[number]): void {
  void i18n.changeLanguage(locale === "system" ? "en" : locale);
}

export function t(message: string, values?: Record<string, unknown>): string {
  if (!isUiMessageKey(message, uiLocalizationResources.en)) return message;
  return i18n.t(message, { ...values, returnObjects: false });
}

registerBootTranslator((message) => t(message));

// A factory call ties identity to the subscription value without closing over old state; React Compiler drops unused useCallback deps.
function createTranslationSnapshot(_subscription: unknown): { t: typeof t; formatLocale: string } {
  return {
    t: (message, values) => t(message, values),
    formatLocale: getFormatLocale(),
  };
}

export function useTranslation(): { t: typeof t; locale: string; formatLocale: string } {
  const { t: reactiveTranslator, i18n: instance } = useReactTranslation(undefined, { i18n });
  const snapshot = useMemo(
    () => createTranslationSnapshot(reactiveTranslator),
    [reactiveTranslator],
  );
  return { ...snapshot, locale: instance.language };
}

const SYSTEM_FORMAT_LOCALE = new Intl.DateTimeFormat().resolvedOptions().locale;

/** Lattice's panel formats in the host language; elsewhere upstream's rule applies. */
export function getFormatLocale(): string {
  return hostLocale() ?? resolveFormatLocale(i18n.language, SYSTEM_FORMAT_LOCALE);
}

let requestedLocale: string = i18n.language;
const appliedCatalogs = new Set<string>(["en"]);

function reportLanguageFailure(error: unknown): void {
  console.warn("Could not apply the interface language", error);
}

function syncNativeLanguage(preference: UiLanguagePreference): void {
  void window.desktopBridge?.setLanguagePreference?.(preference)?.catch(reportLanguageFailure);
}

// Startup waits for this, so it must settle on every failure and keep the language already on screen.
async function applyLanguagePreference(): Promise<void> {
  try {
    let locale = hostLocale();
    if (!locale) {
      const preference = readLanguagePreference();
      syncNativeLanguage(preference);
      locale = resolvePreferredLocale(preference);
    }
    requestedLocale = locale;
    if (i18n.language !== locale || !appliedCatalogs.has(locale)) {
      const catalog = await loadUiCatalog(locale);
      if (requestedLocale !== locale) return;
      // Never overwrite: the bundled Chinese and Lattice's wording win over upstream's catalog.
      for (const [namespace, messages] of Object.entries(catalog ?? {}))
        i18n.addResourceBundle(locale, namespace, messages, true, false);
      appliedCatalogs.add(locale);
      await i18n.changeLanguage(locale);
    }
    if (typeof document !== "undefined") document.documentElement.lang = locale;
  } catch (error) {
    reportLanguageFailure(error);
  }
}

let started: Promise<void> | undefined;

/** Resolves once the preferred language can be rendered; English resolves without a request. */
export function initializeI18n(): Promise<void> {
  if (started) return started;
  const apply = () => void applyLanguagePreference();
  window.addEventListener("languagechange", apply);
  window.addEventListener("storage", (event) => {
    if (event.key === null || event.key === APP_SETTINGS_STORAGE_KEY) apply();
  });
  window.addEventListener(LOCAL_STORAGE_CHANGE_EVENT, (event) => {
    if ((event as CustomEvent<LocalStorageChangeDetail>).detail.key === APP_SETTINGS_STORAGE_KEY)
      apply();
  });
  started = applyLanguagePreference();
  return started;
}
