import { zh } from './locale-zh.js';
import { en } from './locale-en.js';

export const languageStorageKey = 'idealoom-viewer-language';
export const fallbackLanguage = 'en';

// The Chinese source text is the message key. To add a language, add its
// locale module, list it here, and include it in the build's file list.
export const languages = Object.freeze([
  Object.freeze({ id: 'zh', label: '中文', htmlLang: 'zh-CN', messages: zh }),
  Object.freeze({ id: 'en', label: 'English', htmlLang: 'en', messages: en }),
]);

let active = fallbackLanguage;

const normalize = value => typeof value === 'string'
  ? value.trim().toLowerCase().split(/[-_]/)[0] : '';

export function resolveLanguage(value) {
  const id = normalize(value);
  return languages.find(language => language.id === id)?.id;
}

export function currentLanguage() {
  return active;
}

function documentFor(document) {
  return document ?? globalThis.document;
}

function storageFor(document, storage) {
  if (storage !== undefined) return storage;
  try {
    return documentFor(document)?.defaultView?.localStorage ?? globalThis.localStorage;
  } catch {
    // Browser storage is an optional preference, never a requirement.
    return undefined;
  }
}

function applyLanguage(document) {
  const doc = documentFor(document);
  if (!doc) return;
  const language = languages.find(entry => entry.id === active);
  if (doc.documentElement) doc.documentElement.lang = language.htmlLang;
  translateDocument(doc);
}

export function initI18n({ document, storage } = {}) {
  let saved;
  try {
    saved = storageFor(document, storage)?.getItem(languageStorageKey);
  } catch {
    // Use the fallback language when storage is blocked.
  }
  active = resolveLanguage(saved) ?? fallbackLanguage;
  applyLanguage(document);
  return active;
}

export function setLanguage(value, { document, storage, persist = true } = {}) {
  const next = resolveLanguage(value);
  if (!next) return false;
  active = next;
  if (persist) {
    try {
      storageFor(document, storage)?.setItem(languageStorageKey, next);
    } catch {
      // Apply for this visit even when the preference cannot be stored.
    }
  }
  applyLanguage(document);
  return true;
}

export function t(source, values) {
  const template = languages.find(language => language.id === active)?.messages?.[source] ?? source;
  if (!values) return template;
  return template.replace(/\{(\w+)\}/g, (match, name) =>
    Object.hasOwn(values, name) ? String(values[name]) : match);
}

export function translateDocument(document = globalThis.document) {
  if (!document?.querySelectorAll) return;
  for (const element of document.querySelectorAll('[data-i18n]')) {
    element.textContent = t(element.getAttribute('data-i18n'));
  }
  for (const attribute of ['aria-label', 'title', 'placeholder', 'alt']) {
    for (const element of document.querySelectorAll(`[data-i18n-${attribute}]`)) {
      element.setAttribute(attribute, t(element.getAttribute(`data-i18n-${attribute}`)));
    }
  }
}

export function mountLanguageSelect(select, { storage, onChange } = {}) {
  const document = select?.ownerDocument;
  if (!select || !document) return select;
  select.replaceChildren();
  for (const language of languages) {
    const option = document.createElement('option');
    option.value = language.id;
    option.textContent = language.label;
    option.lang = language.htmlLang;
    select.append(option);
  }
  select.value = active;
  select.addEventListener('change', () => {
    if (setLanguage(select.value, { document, storage })) onChange?.(active);
    else select.value = active;
  });
  return select;
}
