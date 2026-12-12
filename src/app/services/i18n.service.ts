import { Injectable, signal } from '@angular/core';

export interface LanguageOption {
  code: string;
  label: string;
}

export const SUPPORTED_LANGUAGES: LanguageOption[] = [
  { code: 'en', label: 'English' },
  { code: 'de', label: 'Deutsch' },
  { code: 'es-ES', label: 'Español (España)' },
  { code: 'es-419', label: 'Español (Latinoamérica)' },
  { code: 'fr', label: 'Français' },
  { code: 'it', label: 'Italiano' },
  { code: 'pl', label: 'Polski' },
  { code: 'pt', label: 'Português (Brasil)' },
  { code: 'ru', label: 'Русский' },
  { code: 'ko', label: '한국어' },
  { code: 'ja', label: '日本語' },
  { code: 'zh-Hans', label: '简体中文' },
  { code: 'zh-Hant', label: '繁體中文' },
];

@Injectable({
  providedIn: 'root',
})
export class I18nService {
  readonly currentLang = signal<string>('en');
  readonly loaded = signal<boolean>(false);

  private enDict: Record<string, unknown> = {};
  private activeDict: Record<string, unknown> = {};
  private cache = new Map<string, Record<string, unknown>>();

  async init(initialLang = 'en'): Promise<void> {
    if (!this.cache.has('en')) {
      const en = await this.fetchLocale('en');
      this.enDict = en;
      this.cache.set('en', en);
    }
    await this.setLanguage(initialLang);
    this.loaded.set(true);
  }

  async setLanguage(lang: string): Promise<void> {
    const normalized = SUPPORTED_LANGUAGES.some((l) => l.code === lang) ? lang : 'en';
    if (!this.cache.has(normalized)) {
      const dict = await this.fetchLocale(normalized);
      this.cache.set(normalized, dict);
    }
    this.activeDict = this.cache.get(normalized) ?? this.enDict;
    this.currentLang.set(normalized);
  }

  private async fetchLocale(lang: string): Promise<Record<string, unknown>> {
    try {
      const resp = await fetch(`assets/locales/${lang}.json`);
      if (!resp.ok) return {};
      return (await resp.json()) as Record<string, unknown>;
    } catch {
      return {};
    }
  }

  has(key: string): boolean {
    return this.lookup(this.activeDict, key) !== undefined || this.lookup(this.enDict, key) !== undefined;
  }

  t(key: string, params?: Record<string, string | number>, fallback?: string): string {
    let val = this.lookup(this.activeDict, key) ?? this.lookup(this.enDict, key);
    if (typeof val !== 'string') {
      return fallback ?? this.humanizeKey(key);
    }
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        val = val.replace(new RegExp(`\\{\\{\\s*${k}\\s*\\}\\}`, 'g'), String(v));
      }
    }
    return val;
  }

  private lookup(dict: Record<string, unknown>, key: string): string | undefined {
    if (!key) return undefined;
    if (typeof dict[key] === 'string') return dict[key] as string;
    const parts = key.split('.');
    let cur: unknown = dict;
    for (const p of parts) {
      if (!cur || typeof cur !== 'object') return undefined;
      cur = (cur as Record<string, unknown>)[p];
    }
    return typeof cur === 'string' ? cur : undefined;
  }

  private humanizeKey(key: string): string {
    const last = key.split('.').slice(-2)[0] || key;
    return last
      .replace(/^native_/, '')
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }
}
