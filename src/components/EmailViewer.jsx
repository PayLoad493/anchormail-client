import React, { useState, useEffect } from 'react';
import {
  ShieldCheck, Lock, Star, Trash2, Reply, Download,
  Paperclip, FileText, Copy, Check, ExternalLink, ShieldAlert, ShieldOff, RotateCcw, ArrowLeft
} from 'lucide-react';
import Modal from './ui/Modal';
import Button from './ui/Button';
import { cleanSenderName, isOfficialSender } from '../utils/senders';
import { mailStamp } from '../utils/mailStamp';
import { stripTrackingParams } from '../utils/linkPrivacy';

// Remote images are fetched by the AnchorMail server on the reader's behalf.
const IMAGE_PROXY_URL = 'https://anchormail.top/img-proxy';

const TOOLBAR_BUTTON = 'flex h-8 w-8 items-center justify-center rounded-lg text-vault-text-400 transition-colors duration-150 hover:bg-white/[0.07] hover:text-vault-text-100';

// Muted avatar tints (same palette as the message list).
const AVATAR_TONES = [
  'bg-slate-500/20 text-slate-200',
  'bg-stone-500/20 text-stone-200',
  'bg-emerald-500/15 text-emerald-200',
  'bg-sky-500/15 text-sky-200',
  'bg-violet-500/15 text-violet-200',
  'bg-rose-500/15 text-rose-200',
  'bg-amber-500/15 text-amber-200'
];

function avatarTone(seed) {
  let hash = 0;
  for (const char of String(seed || '')) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}

function initialsOf(name) {
  const cleaned = String(name || '').replace(/[^\p{L}\p{N} ]/gu, '').trim();
  if (!cleaned) return '?';
  const parts = cleaned.split(/\s+/);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : parts[0].slice(0, 2)).toUpperCase();
}

// Shown above a message whose sender could not be fully verified, so a forged
// "from" address or mail that never was end-to-end encrypted is never mistaken
// for the real thing. Verified, own and system mail show nothing extra.
function TrustBanner({ msg, accountEmail, keyTrusted, onKeyTrusted }) {
  const sender = msg.senderEmail || 'this sender';
  let tone = null;
  let title = '';
  let text = '';
  if (msg.trust === 'spoofed') {
    tone = 'red';
    title = 'Forged sender';
    text = `This message claims to be from ${sender}, but it did not come through AnchorMail. It is almost certainly a forgery - do not click links or act on it.`;
  } else if (msg.trust === 'key-changed' && !keyTrusted) {
    tone = 'amber';
    title = 'Sender key changed';
    text = `The signing key for ${sender} is different from the one this device saw before. The sender may have recreated their account - or someone may be impersonating them.${msg.signature?.keyFingerprint ? ` New key: ${msg.signature.keyFingerprint}` : ''}`;
  } else if (msg.trust === 'unverified') {
    tone = 'amber';
    title = 'Sender not verified';
    text = `This message says it is from ${sender}, but it carries no valid signature. It may come from an older AnchorMail version - or be forged. Treat it with care.`;
  } else if (msg.trust === 'external') {
    tone = 'neutral';
    title = 'From outside AnchorMail';
    text = 'This message was sent from another email service. It was encrypted for you when it arrived, but it was not end-to-end encrypted by the sender.';
  }
  if (!tone) return null;

  const toneClass = {
    red: 'bg-red-500/[0.09] text-red-200 ring-red-500/25',
    amber: 'bg-amber-500/[0.08] text-amber-200 ring-amber-500/20',
    neutral: 'bg-white/[0.04] text-vault-text-400 ring-white/[0.06]'
  }[tone];
  const canTrustKey = msg.trust === 'key-changed' && msg.signature?.signerKey && window.anchorMail?.trustContactKey;

  return (
    <div className={`col-span-2 mt-4 flex items-start gap-2.5 rounded-xl px-3.5 py-3 text-[13px] leading-relaxed ring-1 ring-inset sm:col-start-2 ${toneClass}`} role="status">
      {tone === 'neutral' ? <ShieldOff className="mt-0.5 h-4 w-4 shrink-0" /> : <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />}
      <div className="min-w-0">
        <p className="font-semibold">{title}</p>
        <p className="mt-0.5 [overflow-wrap:anywhere]">{text}</p>
        {canTrustKey && (
          <button
            type="button"
            onClick={async () => {
              const result = await window.anchorMail.trustContactKey({
                account: accountEmail,
                contact: msg.senderEmail,
                kind: 'auth',
                publicKey: msg.signature.signerKey
              });
              if (result?.success) onKeyTrusted();
            }}
            className="mt-2 rounded-md bg-amber-500/15 px-2.5 py-1 text-xs font-medium text-amber-100 transition-colors hover:bg-amber-500/25"
          >
            I trust this new key
          </button>
        )}
      </div>
    </div>
  );
}

export default function EmailViewer({ email, threadMessages = [], currentUserEmail, getImageProxyToken, onToggleStar, onDeleteEmail, onRestoreEmail, onBlockSender, onReply, onCloseView }) {
  const [viewMode, setViewMode] = useState('rendered');
  const [copied, setCopied] = useState(false);
  const [phishingModalUrl, setPhishingModalUrl] = useState(null);
  const [linkPrivacyNote, setLinkPrivacyNote] = useState({ removed: [], tracked: false });
  // Remote images let a sender see when and from where a message is opened, so
  // they stay blocked until the reader allows them for this message.
  const [showRemoteImages, setShowRemoteImages] = useState(false);
  const [imageProxyToken, setImageProxyToken] = useState('');
  const [imageLoadState, setImageLoadState] = useState('idle');
  const [trustedKeyMessageIds, setTrustedKeyMessageIds] = useState(() => new Set());
  useEffect(() => {
    setShowRemoteImages(false);
    setImageProxyToken('');
    setImageLoadState('idle');
  }, [email?.id]);

  if (!email) {
    return (
      <div className="animate-fadeIn flex flex-1 flex-col items-center justify-center bg-vault-ink-950 p-8 text-vault-text-500">
        <Lock className="mb-4 h-9 w-9 text-vault-text-500" strokeWidth={1.3} />
        <h3 className="text-[15px] font-medium text-vault-text-300">Select a message</h3>
        <p className="mt-1 max-w-xs text-center text-[13px] text-vault-text-500">
          Messages are decrypted on this device when you open them.
        </p>
      </div>
    );
  }

  const handleLinkClick = (url, e) => {
    e.preventDefault();
    // Known tracking identifiers are dropped before the link is shown or opened.
    const { url: cleanedUrl, removed, tracked } = stripTrackingParams(url);
    setLinkPrivacyNote({ removed, tracked });
    setPhishingModalUrl(cleanedUrl);
  };

  // Asks the server for a short-lived pass to fetch this message's images; the
  // images then load through the server instead of straight from the sender.
  const loadRemoteImages = async () => {
    if (!getImageProxyToken) {
      setImageLoadState('error');
      return;
    }
    setImageLoadState('loading');
    try {
      const token = await getImageProxyToken();
      if (!token) throw new Error('No image pass was issued.');
      setImageProxyToken(token);
      setShowRemoteImages(true);
      setImageLoadState('idle');
    } catch (error) {
      console.warn('[Remote Images]', error.message);
      setImageLoadState('error');
    }
  };

  const handleConfirmOpenLink = () => {
    if (phishingModalUrl) {
      window.anchorMail?.openExternal(phishingModalUrl).catch((error) => console.warn('Blocked external link:', error.message));
    }
    setPhishingModalUrl(null);
  };

  const parseRgb = (value) => {
    if (!value) return null;
    const match = String(value).trim().match(/^rgba?\((\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (match) return { r: match[1] | 0, g: match[2] | 0, b: match[3] | 0 };
    return null;
  };

  const luminance = (color) => {
    if (!color) return 1;
    return (0.299 * color.r + 0.587 * color.g + 0.114 * color.b) / 255;
  };

  const isTransparent = (value) => {
    if (!value) return true;
    const color = parseRgb(value);
    if (!color) return true;
    return /^rgba\(\d+,\s*\d+,\s*\d+,\s*0(?:\.0+)?\)$/i.test(String(value).trim()) || (String(value).trim() === 'transparent');
  };

  const applyReadableTextColors = (document) => {
    const view = document.defaultView;
    if (!view) return;

    const effectiveBackground = (element) => {
      let current = element;
      while (current && current !== document.documentElement) {
        const bg = view.getComputedStyle(current).backgroundColor;
        if (!isTransparent(bg)) return parseRgb(bg);
        current = current.parentNode;
      }
      const htmlBg = view.getComputedStyle(document.documentElement).backgroundColor;
      if (!isTransparent(htmlBg)) return parseRgb(htmlBg);
      return { r: 255, g: 255, b: 255 };
    };

    const elements = [...document.querySelectorAll('body, body *')];
    for (const element of elements) {
      const style = view.getComputedStyle(element);
      const text = parseRgb(style.color);
      if (!text || luminance(text) <= 0.72) continue;
      const background = effectiveBackground(element);
      if (luminance(background) <= 0.78) continue;
      element.style.setProperty('color', '#000000', 'important');
    }

    const bodyBg = document.body ? view.getComputedStyle(document.body).backgroundColor : null;
    if (bodyBg && !isTransparent(bodyBg)) {
      const root = document.documentElement;
      root.style.setProperty('background-color', bodyBg, 'important');
    }
  };

  // Preheader/preview text must stay invisible (it's only meant for inbox
  // previews). Pattern-matching raw style strings misses too many real-world
  // ESP variants, so instead this checks the actual COMPUTED result once the
  // iframe has rendered — catches display:none, visibility:hidden, opacity:0,
  // and the common "shrink to 0/1px" trick regardless of how it's authored.
  const stripHiddenPreviewText = (document) => {
    const view = document.defaultView;
    if (!view) return;
    for (const element of [...document.querySelectorAll('body, body *')]) {
      if (!element.isConnected) continue;
      const style = view.getComputedStyle(element);
      const textIndentPx = parseFloat(style.textIndent);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        parseFloat(style.opacity) === 0 ||
        (Number.isFinite(textIndentPx) && textIndentPx < -100) ||
        /^rect\(0px,?\s*0px,?\s*0px,?\s*0px\)$/.test(style.clip || '')
      ) {
        element.remove();
        continue;
      }
      const hasVisibleText = (element.textContent || '').replace(/[\s ​‌‍﻿]/g, '').length > 0;
      if (!hasVisibleText) continue;
      const rect = element.getBoundingClientRect();
      // Either dimension pinned to ~0 is enough — many ESPs only clamp
      // max-height (not width) to hide preview text, leaving the box full
      // width but visually empty.
      if (rect.width <= 1 || rect.height <= 1) {
        element.remove();
        continue;
      }
      // Off-screen positioning (the classic accessibility-hiding trick,
      // sometimes reused for preheaders): fully outside the viewport.
      if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= view.innerWidth) element.remove();
    }
  };

  const handleEmailFrameLoad = (event) => {
    const frame = event.currentTarget;
    const document = frame.contentDocument;
    frame._anchorMailCleanup?.();
    if (!document) {
      frame.style.height = '12rem';
      frame.dataset.loaded = 'true';
      return;
    }

    stripHiddenPreviewText(document);
    applyReadableTextColors(document);

    document.addEventListener('click', (clickEvent) => {
      const link = clickEvent.target.closest('a');
      if (link?.href) {
        clickEvent.preventDefault();
        handleLinkClick(link.href, clickEvent);
      }
    });

    const resizeFrame = () => {
      try {
        const bodyHeight = document.body?.scrollHeight ?? 0;
        const docHeight = document.documentElement?.scrollHeight ?? 0;
        // Min height keeps short mails (e.g. a Discord code) a proper box;
        // exact content height removes the inner scrollbar entirely. Kept
        // small so a one-line plain-text mail doesn't render as a mostly
        // empty slab (192px was excessive for that case).
        const height = Math.max(bodyHeight, docHeight, 64);
        frame.style.height = `${Math.ceil(height)}px`;
        frame.dataset.loaded = 'true';
      } catch {
        frame.style.height = '12rem';
        frame.dataset.loaded = 'true';
      }
    };

    requestAnimationFrame(resizeFrame);
    const delayedResize = setTimeout(resizeFrame, 250);
    // Late layout shifts (webfonts, slow images) re-trigger a fit.
    const lateResize = setTimeout(resizeFrame, 1500);
    const images = [...document.querySelectorAll('img')];
    images.forEach((image) => {
      image.addEventListener('load', resizeFrame);
      image.addEventListener('error', resizeFrame);
    });
    document.fonts?.ready?.then(resizeFrame).catch(() => {});

    const FrameResizeObserver = frame.contentWindow?.ResizeObserver || ResizeObserver;
    const resizeObserver = new FrameResizeObserver(resizeFrame);
    if (document.documentElement) resizeObserver.observe(document.documentElement);
    if (document.body) resizeObserver.observe(document.body);
    window.addEventListener('resize', resizeFrame);
    frame._anchorMailCleanup = () => {
      clearTimeout(delayedResize);
      clearTimeout(lateResize);
      resizeObserver.disconnect();
      window.removeEventListener('resize', resizeFrame);
      images.forEach((image) => {
        image.removeEventListener('load', resizeFrame);
        image.removeEventListener('error', resizeFrame);
      });
    };
  };

  // Preheader/preview text (meant only for inbox snippets) sits near the
  // very start of the body and is hidden via a wide variety of techniques —
  // display:none, visibility:hidden, opacity:0, max-height/height/font-size/
  // line-height:0, mso-hide, negative text-indent, or a class name — often
  // combined, and rarely all in the exact same way twice. Rather than only
  // pattern-matching CSS strings, this also uses structure: a preheader is
  // always a short, plain, image/table-free text block among the first few
  // top-level children of body — real content practically never looks like
  // that. Runs first, before any other processing touches the markup.
  const stripLikelyPreheader = (document) => {
    const body = document.body;
    if (!body) return;
    const hiddenPattern = /display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:[^.\d]|$)|max-height\s*:\s*0|(?<!max-)height\s*:\s*0|font-size\s*:\s*0|line-height\s*:\s*0|mso-hide\s*:\s*all|text-indent\s*:\s*-\d{3,}/i;
    for (const element of [...body.children].slice(0, 5)) {
      if (element.querySelector('img, table')) continue;
      const text = (element.textContent || '').trim();
      if (!text || text.length > 400) continue;
      const style = element.getAttribute('style') || '';
      const className = element.className || '';
      if (hiddenPattern.test(style) || /preheader|preview-?text/i.test(className)) element.remove();
    }
  };

  // Removes every `@media (... prefers-color-scheme: dark ...) { ... }`
  // block from a stylesheet, including nested rules inside it. Brace-depth
  // tracking (rather than a single non-greedy regex) is needed because the
  // block's own body is itself made of `{...}` rules.
  const stripPrefersDarkBlocks = (css) => {
    let result = '';
    let i = 0;
    const opener = /@media[^{]*prefers-color-scheme\s*:\s*dark[^{]*\{/i;
    while (i < css.length) {
      const match = opener.exec(css.slice(i));
      if (!match) {
        result += css.slice(i);
        break;
      }
      result += css.slice(i, i + match.index);
      let depth = 1;
      let j = i + match.index + match[0].length;
      while (j < css.length && depth > 0) {
        if (css[j] === '{') depth += 1;
        else if (css[j] === '}') depth -= 1;
        j += 1;
      }
      i = j;
    }
    return result;
  };

  // Strips height/min-height declarations from a stylesheet, but never
  // touches anything inside an `@media` block. A responsive template (Apple's
  // receipt emails are a real example) can rely on a media query to swap a
  // hidden section's height from 0 to a real value once it's revealed -
  // stripping that override left the revealed content permanently pinned at
  // zero height, which stripHiddenPreviewText's post-load rect check then
  // read as "still hidden" and deleted outright. The original bug this
  // stripping exists for (an unconditional `.banner { height: 400px; }`
  // reserving blank space when its image fails) is always a top-level rule,
  // never inside a media block, so scoping the strip this way still fixes
  // that case with no loss.
  const stripHeightOutsideMedia = (css) => {
    const stripHeights = (segment) => segment.replace(/([;{])\s*(?:min-)?height\s*:\s*(?!0(?:px)?\s*(?:;|\}))[^;}]+;?/gi, '$1');
    let result = '';
    let i = 0;
    const opener = /@media[^{]*\{/i;
    while (i < css.length) {
      const match = opener.exec(css.slice(i));
      if (!match) {
        result += stripHeights(css.slice(i));
        break;
      }
      result += stripHeights(css.slice(i, i + match.index));
      let depth = 1;
      let j = i + match.index + match[0].length;
      while (j < css.length && depth > 0) {
        if (css[j] === '{') depth += 1;
        else if (css[j] === '}') depth -= 1;
        j += 1;
      }
      result += css.slice(i + match.index, j);
      i = j;
    }
    return result;
  };

  // Embedded (data:) images are always fine; anything fetched from the network
  // is only allowed once the reader has chosen to load remote images.
  const hasRemoteImages = (content) => /<img[^>]+src\s*=\s*["']?\s*https?:|url\(\s*["']?\s*https?:|background\s*=\s*["']?\s*https?:|srcset\s*=\s*["'][^"']*https?:/i.test(String(content || ''));

  // How many remote <img> a message holds, and how many of those are 1-2 pixel
  // images, which exist only to report that the message was opened.
  const describeRemoteImages = (content) => {
    const document = new DOMParser().parseFromString(String(content || ''), 'text/html');
    const remote = [...document.querySelectorAll('img')].filter((image) => /^https?:/i.test((image.getAttribute('src') || '').trim()));
    const isTiny = (value) => /^\s*[0-2](?:px)?\s*$/.test(String(value || ''));
    const pixels = remote.filter((image) => {
      const style = image.getAttribute('style') || '';
      return isTiny(image.getAttribute('width')) || isTiny(image.getAttribute('height'))
        || /(?:^|;)\s*(?:width|height)\s*:\s*[0-2](?:px)?\s*(?:;|$)/i.test(style);
    }).length;
    return { total: remote.length, pixels };
  };

  // What an image address becomes inside the message: embedded (data:) images
  // stay as they are, remote ones are fetched through the AnchorMail server
  // (so the sender never sees the reader's address) once the reader allows it,
  // and anything else is dropped.
  const getEmailFrameDocument = (content, allowRemoteImages = false, proxyToken = '') => {
    const resolveImageUrl = (value) => {
      if (/^data:image\//i.test(value)) return value;
      if (allowRemoteImages && proxyToken && /^https:\/\//i.test(value)) {
        return `${IMAGE_PROXY_URL}?t=${encodeURIComponent(proxyToken)}&u=${encodeURIComponent(value)}`;
      }
      return null;
    };
    const neutralizeRemoteCss = (css) => css
      // Forms of remote loading that never use url(): image-set("https://...") and @import.
      .replace(/(?:-webkit-)?image-set\s*\([^)]*\)/gi, 'none')
      .replace(/@import\s+[^;]+;?/gi, '');
    const rewriteCssUrls = (css) => neutralizeRemoteCss(css).replace(/url\s*\(\s*(['"]?)(.*?)\1\s*\)/gi, (_match, _quote, url) => {
      const resolved = resolveImageUrl(url.trim());
      return resolved ? `url("${resolved}")` : 'none';
    });
    const document = new DOMParser().parseFromString(content, 'text/html');
    stripLikelyPreheader(document);
    // Some ESPs (TikTok's transactional templates are a real example) wrap
    // their entire visible content in a `float:left; width:0` container -
    // a multi-client compatibility hack with no real box-model purpose once
    // rendered on its own. It's harmless in most engines, but our own
    // `max-width:100%` override injected below resolves against the
    // CONTAINING BLOCK's width - so on a zero-width float parent, 100%
    // computes to zero and the entire email collapses to nothing, exactly
    // the "email renders as a blank box" symptom. Neutralizing the hack
    // here (there's nothing left for it to protect against once we're the
    // only renderer) lets the actual content lay out normally.
    document.querySelectorAll('[style*="float"]').forEach((element) => {
      const style = element.getAttribute('style') || '';
      if (!/float\s*:\s*(left|right)/i.test(style) || !/width\s*:\s*0(?:px)?\s*(?:;|$)/i.test(style)) return;
      const cleaned = style
        .replace(/float\s*:\s*(left|right)\s*;?/gi, '')
        .replace(/width\s*:\s*0(?:px)?\s*;?/gi, '');
      element.setAttribute('style', cleaned);
    });
    document.querySelectorAll('script, iframe, frame, object, embed, form, input, button, meta[http-equiv], base, link').forEach((element) => element.remove());
    document.querySelectorAll('meta[name="viewport"]').forEach((element) => element.remove());
    document.querySelectorAll('*').forEach((element) => {
      for (const attribute of [...element.attributes]) {
        const value = attribute.value.trim();
        if (attribute.name.toLowerCase().startsWith('on')) element.removeAttribute(attribute.name);
        const attributeName = attribute.name.toLowerCase();
        if (attributeName === 'href' || attributeName === 'xlink:href') {
          // Only real links keep an href. On anything else (SVG <image>, <use>,
          // <feImage>...) it would fetch a remote file as soon as the message
          // opens, before the reader has allowed remote content.
          const isLinkElement = element.tagName.toUpperCase() === 'A' || element.tagName.toUpperCase() === 'AREA';
          if (!isLinkElement || !/^(https?:\/\/|mailto:)/i.test(value)) element.removeAttribute(attribute.name);
          continue;
        }
        if (attributeName === 'src' && element.tagName === 'IMG') {
          const httpsValue = value.replace(/^http:\/\//i, 'https://');
          const resolvedSrc = resolveImageUrl(httpsValue);
          if (resolvedSrc) {
            element.setAttribute(attribute.name, resolvedSrc);
          } else {
            // A disallowed scheme (most commonly cid: for inline/embedded
            // logos) leaves the <img> with no usable src — browsers then
            // render its alt text as plain visible fallback text, which is
            // exactly the "leaked preheader-looking text" bug. Remove the
            // whole element so nothing renders in its place.
            element.remove();
          }
        } else if (attributeName === 'srcset' && element.tagName === 'IMG') {
          const safeCandidates = value.split(',').map((candidate) => candidate.trim()).map((candidate) => candidate.replace(/^http:\/\//i, 'https://')).map((candidate) => {
            // "<url> <descriptor>": only the address is rewritten.
            const [address, ...descriptor] = candidate.split(/\s+/);
            const resolved = resolveImageUrl(address);
            return resolved ? [resolved, ...descriptor].join(' ') : null;
          }).filter(Boolean);
          if (safeCandidates.length) element.setAttribute(attribute.name, safeCandidates.join(', '));
          else element.removeAttribute(attribute.name);
        } else if (attributeName === 'background') {
          // The classic <td background="..."> hero-banner technique (still
          // widely used since Outlook desktop ignores CSS background-image).
          // This used to be unconditionally deleted alongside src/poster/
          // action/formaction, silently dropping every banner image that
          // relied on it - sanitize it the same way <img src> is handled
          // instead of stripping it outright.
          const httpsValue = value.replace(/^http:\/\//i, 'https://');
          const resolvedBackground = resolveImageUrl(httpsValue);
          if (resolvedBackground) {
            element.setAttribute(attribute.name, resolvedBackground);
          } else {
            element.removeAttribute(attribute.name);
          }
        } else if (['src', 'poster', 'action', 'formaction'].includes(attributeName)) {
          element.removeAttribute(attribute.name);
        }
        if (attribute.name.toLowerCase() === 'style') {
          element.setAttribute('style', rewriteCssUrls(value));
        }
      }
    });
    document.querySelectorAll('style').forEach((styleEl) => {
      styleEl.textContent = rewriteCssUrls(styleEl.textContent);
      // Same blank-space cause as the inline-style stripping below, just via
      // a class-based rule in a <style> block instead of an inline style
      // attribute - e.g. `.banner { height: 400px; }` - which the inline-only
      // pass can never see since it never looks inside <style> tags.
      styleEl.textContent = stripHeightOutsideMedia(styleEl.textContent);
      // Dark-mode-aware templates (Roblox's logo swap is a real example)
      // pick a different image/color variant via `@media (prefers-color-
      // scheme: dark)`, meant for an email CLIENT that also goes dark. We
      // always force a white background below regardless of the user's OS
      // theme, so honoring that query here just risks showing a variant
      // designed for a dark surface (e.g. a white logo) on our white
      // background - invisible by definition. Stripping the block leaves
      // only the default/light rules, which assume a light background like
      // ours actually is.
      styleEl.textContent = stripPrefersDarkBlocks(styleEl.textContent);
    });
    // Email templates commonly reserve fixed height for a banner image via a
    // `height` attribute or inline height/min-height style on its container
    // (td/tr/table/div). That reserved space is left behind as a blank gap
    // whenever the image doesn't actually render - not just when its src was
    // stripped above (disallowed scheme), but also when a seemingly valid
    // https image simply fails to load (e.g. the host's hotlink protection
    // rejecting the request because referrerPolicy="no-referrer" sends none).
    // The already-injected `img { height: auto }` rule means the image itself
    // always sizes to its actual (or zero) rendered size regardless, so the
    // container's own explicit height is never something worth preserving.
    // Zero itself is deliberately left alone (see the (?!0...) exception
    // above and below) - some templates (TikTok's header icons are a real
    // example) set height:0 on a wrapper on purpose, relying on visible
    // overflow to show its child without the wrapper reserving any layout
    // space. Stripping that zero turns it into the child's real height,
    // which can shove other content around or overlap it.
    document.querySelectorAll('td, tr, table, div').forEach((element) => {
      element.removeAttribute('height');
      const style = element.getAttribute('style');
      if (style) {
        const cleaned = style.replace(/(?:^|;)\s*(?:min-)?height\s*:\s*(?!0(?:px)?\s*(?:;|$))[^;]+/gi, '');
        if (cleaned !== style) element.setAttribute('style', cleaned);
      }
    });
    // Some templates reserve space for a hero image/video via the classic
    // aspect-ratio trick: a wrapper with padding-top/bottom expressed as a
    // percentage, and an absolutely-positioned <img>/<video> filling it.
    // That wrapper contains an image, so the spacer-padding pass below
    // (which only targets content-free elements) never touches it - and
    // our own `img { height: auto }` rule already sizes the image
    // correctly, so the reserved percentage padding just leaves blank
    // space whenever the trick's assumed width doesn't hold, or the image
    // is smaller than the space reserved for it, or fails to load.
    document.querySelectorAll('td, div, tr, table').forEach((element) => {
      const style = element.getAttribute('style');
      if (!style || !/padding(?:-top|-bottom)?\s*:\s*[\d.]+%/i.test(style)) return;
      if (!element.querySelector('img, video')) return;
      const cleaned = style.replace(/(?:^|;)\s*padding(?:-top|-bottom)?\s*:\s*[\d.]+%[^;]*/gi, '');
      if (cleaned !== style) element.setAttribute('style', cleaned);
    });
    // Marketing-platform templates (SendGrid Marketing Campaigns and similar
    // builders) pad out vertical rhythm with empty "spacer" cells - some
    // genuinely large (seen up to 96px). That's reasonable in a full-width
    // desktop inbox, but disproportionate in AnchorMail's compact reading
    // pane. Cap padding only on elements with no visible text/image content,
    // so real content's own spacing is never touched.
    const MAX_SPACER_PADDING_PX = 16;
    document.querySelectorAll('td, div, tr, table').forEach((element) => {
      const hasContent = (element.textContent || '').trim().length > 0 || element.querySelector('img, a');
      if (hasContent) return;
      const style = element.getAttribute('style');
      if (!style) return;
      const capped = style.replace(/(padding(?:-top|-right|-bottom|-left)?)\s*:\s*([^;]+)/gi, (_match, prop, valueList) => {
        const values = valueList.trim().split(/\s+/).map((token) => {
          const pxMatch = token.match(/^([\d.]+)px$/);
          if (!pxMatch) return token;
          return parseFloat(pxMatch[1]) > MAX_SPACER_PADDING_PX ? `${MAX_SPACER_PADDING_PX}px` : token;
        });
        return `${prop}: ${values.join(' ')}`;
      });
      if (capped !== style) element.setAttribute('style', capped);
    });
    // Explicitly class-named preheader containers are unambiguous - safe to
    // strip immediately. Inline display:none/visibility:hidden/etc. used to
    // be stripped here too, but that blindly matched more than preheaders:
    // Apple's receipt emails (a real example) ship a hidden "mobile" content
    // block (inline display:none) alongside a visible "desktop" block,
    // swapped by a max-width media query at render time. Removing the
    // hidden block here - before the iframe ever loads and the media query
    // gets a chance to flip which one applies - deleted the only content
    // that was ever going to end up visible in our narrow reading pane,
    // rendering the whole message blank. stripHiddenPreviewText() (below,
    // runs post-load via getComputedStyle) already covers genuinely hidden
    // preheader text correctly, since it accounts for exactly this kind of
    // conditional CSS instead of only ever looking at the raw inline style.
    document.querySelectorAll('.preheader, .preheader-hide, [class*="preheader"]').forEach((element) => element.remove());
    const viewport = document.createElement('meta');
    viewport.name = 'viewport';
    viewport.content = 'width=device-width, initial-scale=1';
    document.head.prepend(viewport);
    const csp = document.createElement('meta');
    csp.httpEquiv = 'Content-Security-Policy';
    csp.content = `default-src 'none'; img-src data:${allowRemoteImages ? ' https:' : ''}; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'`;
    document.head.prepend(csp);
    const style = document.createElement('style');
    style.textContent = `
      * {
        box-sizing: border-box;
      }
      html {
        background-color: #ffffff;
      }
      /* An empty heading (e.g. a template's unused "email-header" slot)
         still occupies its browser-default margin box even with zero
         content - the Roblox code email is a real example of this. */
      h1:empty, h2:empty, h3:empty, h4:empty, h5:empty, h6:empty {
        margin: 0 !important;
      }
      html, body {
        margin: 0;
        width: 100%;
        max-width: 100%;
        overflow-x: hidden;
        overflow-y: hidden;
        border: 0 !important;
        outline: 0 !important;
        box-shadow: none !important;
        -webkit-text-size-adjust: 100%;
        text-size-adjust: 100%;
        color: #000000;
      }
      body {
        min-width: 0;
        font-family: Arial, Helvetica, sans-serif;
        padding: 14px 16px;
        box-sizing: border-box;
      }
      body > table,
      body > center > table,
      body > div > table {
        width: 100% !important;
        max-width: 100% !important;
      }
      a { overflow-wrap: anywhere; word-break: break-word; }
      img, video { max-width: 100% !important; }
      img, video { height: auto !important; }
      table { width: 100% !important; max-width: 100% !important; table-layout: fixed !important; }
      // overflow-wrap (not the more aggressive word-break: break-word,
      // removed here) only breaks a word if it can't fit on its own line -
      // word-break would snap letter-by-letter even when there's room to
      // wrap normally, which is exactly what happened to short table-cell
      // labels (Apple's receipt "APPLE ACCOUNT" is a real example) once
      // table-layout:fixed below squeezes their original wide-desktop
      // columns into our much narrower reading pane.
      td, th, p, div, span, li { overflow-wrap: break-word; }
      div, p, span, a, li, ul, ol, blockquote, h1, h2, h3, h4, h5, h6 { max-width: 100% !important; }
      nobr, [style*="nowrap"] { white-space: normal !important; }
      pre, code { white-space: pre-wrap !important; word-break: break-word; font-size: 12px !important; }
      blockquote,
      .gmail_quote,
      .gmail_quote_container {
        margin: 14px 0 4px 10px !important;
        padding-left: 14px !important;
        border-left: 2px solid #334155 !important;
        color: #94a3b8 !important;
        opacity: .9;
      }
    `;
    document.head.appendChild(style);

    return `<!doctype html>${document.documentElement.outerHTML}`;
  };

  const getPlainText = (content) => {
    if (!content || !/<[a-z!][\s\S]*>/i.test(content)) return content || '';

    const document = new DOMParser().parseFromString(content, 'text/html');
    document.querySelectorAll(
      'head, style, script, noscript, template, xml, svg, .preheader, .preheader-hide, [class*="preheader"], [style*="display:none"], [style*="display: none"], [style*="visibility:hidden"], [style*="visibility: hidden"], [style*="opacity:0"], [style*="opacity: 0"], [style*="max-height:0"], [style*="max-height: 0"], [style*="mso-hide"]'
    ).forEach((element) => element.remove());
    document.querySelectorAll('br').forEach((element) => element.replaceWith('\n'));
    document.querySelectorAll('p, div, h1, h2, h3, h4, h5, h6, li, tr').forEach((element) => element.append('\n'));

    return (document.body.textContent || '')
      .replace(/\u00a0/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  };

  // Gmail/Outlook wrap even one-line plain text in a bare <div>/<span>
  // (e.g. `<div dir="ltr">hi</div>`) - only content with real formatting
  // (images, tables, links, lists, headings, or explicit inline styling)
  // actually needs the sandboxed white iframe. Everything else renders like
  // a native AnchorMail plain-text message so mail from outside senders
  // doesn't look visually out of place next to the rest of the thread.
  const isRichHtmlContent = (content) => {
    if (!content || !/<[a-z][\s\S]*>/i.test(content)) return false;
    return /<(img|table|a[\s>]|ul|ol|li|h[1-6]|blockquote|hr)\b/i.test(content) || /style\s*=/i.test(content);
  };

  const hasHtmlContent = (message) => {
    const isLegacyAnchorTemplate = message.senderEmail?.toLowerCase().endsWith('@anchormail.top')
      && message.htmlBody?.includes('AnchorMail Encrypted Payload');
    const content = isLegacyAnchorTemplate ? message.body : (message.htmlBody || message.body);
    return isRichHtmlContent(content);
  };

  // Helper to parse HTML / text safely, transform URLs into clickable links with phishing warnings, and render clean styled HTML tags
  const renderMessageContent = (message = email) => {
    const isLegacyAnchorTemplate = message.senderEmail?.toLowerCase().endsWith('@anchormail.top')
      && message.htmlBody?.includes('AnchorMail Encrypted Payload');
    const rawContent = isLegacyAnchorTemplate ? message.body : (message.htmlBody || message.body);
    if (!rawContent) return null;

    const isHtml = isRichHtmlContent(rawContent);

    if (isHtml) {
      return (
        <>
          {!showRemoteImages && hasRemoteImages(rawContent) && (() => {
            const { total, pixels } = describeRemoteImages(rawContent);
            return (
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/[0.04] px-3 py-2 text-xs text-vault-text-400 ring-1 ring-inset ring-white/[0.06]">
                <span>
                  {total > 0 ? `${total} remote ${total === 1 ? 'image' : 'images'} blocked` : 'Remote images blocked'}
                  {pixels > 0 ? ` (${pixels} ${pixels === 1 ? 'is a tracking pixel' : 'are tracking pixels'})` : ''}.
                  {' '}Loading them tells the sender that you opened this message, and when. Your address and location stay hidden because AnchorMail fetches them for you.
                  {imageLoadState === 'error' ? ' The images could not be loaded just now - try again.' : ''}
                </span>
                <button
                  type="button"
                  onClick={loadRemoteImages}
                  disabled={imageLoadState === 'loading'}
                  className="shrink-0 rounded-md bg-white/[0.08] px-2.5 py-1 font-medium text-vault-text-100 transition-colors hover:bg-white/[0.14] disabled:opacity-60"
                >
                  {imageLoadState === 'loading' ? 'Loading...' : 'Load images'}
                </button>
              </div>
            );
          })()}
          <iframe
            title={`Message: ${message.subject}`}
            // allow-same-origin is required so the parent can auto-size the
            // frame and intercept link clicks. Scripts stay blocked by the
            // sandbox, and mail HTML is sanitized before rendering.
            sandbox="allow-same-origin"
            referrerPolicy="no-referrer"
            srcDoc={getEmailFrameDocument(rawContent, showRemoteImages, imageProxyToken)}
            onLoad={handleEmailFrameLoad}
            className="email-html-frame block w-full min-w-0 max-w-full rounded-lg border-0 bg-transparent shadow-none outline-none"
          />
        </>
      );
    }

    // High contrast 6-digit verification code regex matcher (e.g. 123456 or 123-456)
    const codeRegex = /\b(\d{3}[-\s]?\d{3}|\d{6})\b/g;

    // rawContent may still be a plain-text-equivalent HTML wrapper (e.g.
    // Gmail's `<div dir="ltr">hi</div>`) since isHtml above only screens out
    // genuinely rich markup - strip it down to real plain text first.
    const plainContent = /<[a-z][\s\S]*>/i.test(rawContent) ? getPlainText(rawContent) : rawContent;
    const lines = plainContent.split('\n');

    return (
      <div className="min-w-0 max-w-full overflow-hidden py-1 font-sans text-[15px] font-normal leading-[1.7] text-vault-text-100 select-text [overflow-wrap:anywhere]">
        {lines.map((line, lineIdx) => {
          const urlRegex = /(https?:\/\/[^\s<]+)/g;
          const parts = line.split(urlRegex);

          return (
            <div key={lineIdx} className={`min-w-0 max-w-full min-h-[1.25rem] my-1 [overflow-wrap:anywhere] ${line.trim().startsWith('>') ? 'ml-2 border-l-2 border-slate-700 pl-3 text-slate-400' : ''}`}>
              {parts.map((part, pIdx) => {
                if (part.match(urlRegex)) {
                  return (
                    <a
                      key={pIdx}
                      href={part}
                      onClick={(e) => handleLinkClick(part, e)}
                      className="inline max-w-full text-vault-brass-400 hover:text-vault-brass-300 font-mono text-xs underline underline-offset-2 break-all group transition my-0.5"
                    >
                      <span>{part}</span>
                      <ExternalLink className="ml-1 w-3 h-3 text-vault-brass-400 inline group-hover:translate-x-0.5 transition-transform" />
                    </a>
                  );
                }

                // Check for verification codes and highlight in high contrast cyan block
                const subParts = part.split(codeRegex);
                return subParts.map((sub, sIdx) => {
                  if (sub.match(codeRegex)) {
                    return (
                      <span key={sIdx} className="inline-block px-2.5 py-1 mx-1 bg-vault-brass-500/20 border border-vault-brass-500/40 rounded-lg font-mono font-bold text-vault-brass-300 text-base shadow-sm tracking-widest">
                        {sub}
                      </span>
                    );
                  }
                  return <span key={sIdx}>{sub}</span>;
                });
              })}
            </div>
          );
        })}
      </div>
    );
  };

  const toSafeBase64 = (str) => {
    if (!str) return '';
    try {
      const bytes = new TextEncoder().encode(str);
      let binary = '';
      const len = bytes.byteLength;
      for (let i = 0; i < len; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      return btoa(binary);
    } catch (e) {
      return btoa('Plaintext content placeholder');
    }
  };

  const isBlockedMessage = email.folder === 'blocked';

  const handleCopyPayload = (content) => {
    navigator.clipboard.writeText(content);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownloadAttachment = async (att) => {
    try {
      if (window.anchorMail) {
        const result = await window.anchorMail.downloadAttachment(att);
        if (result && result.success === false) throw new Error(result.error || 'Attachment could not be saved.');
      } else {
        alert(`Saved attachment: ${att.name}`);
      }
    } catch (e) {
      console.error('Download save error:', e);
    }
  };

  return (
    <div className="email-viewer-scroll flex h-full min-w-0 flex-1 flex-col bg-vault-ink-950">
      {/* Toolbar */}
      <div className="email-viewer-toolbar sticky top-0 z-10 flex flex-wrap items-center justify-between gap-x-2 gap-y-2 border-b border-white/[0.05] bg-vault-ink-950/85 px-3 backdrop-blur-md sm:px-5">
        <div className="flex min-w-0 items-center gap-0.5">
          {onCloseView && (
            <button
              onClick={onCloseView}
              className={`${TOOLBAR_BUTTON} -ml-1.5 mr-1 lg:hidden`}
              title="Back"
              aria-label="Back to list"
            >
              <ArrowLeft className="h-[18px] w-[18px]" />
            </button>
          )}
          <button
            onClick={() => onReply(email)}
            className="mr-1 inline-flex h-8 items-center gap-1.5 rounded-lg bg-white/[0.06] px-3 text-[13px] font-medium text-vault-text-100 ring-1 ring-inset ring-white/[0.08] transition-colors duration-150 hover:bg-white/[0.1]"
          >
            <Reply className="h-3.5 w-3.5" />
            Reply
          </button>
          <button
            onClick={() => onToggleStar(email.id)}
            className={`${TOOLBAR_BUTTON} ${email.starred ? 'text-vault-brass-400' : ''}`}
            title={email.starred ? 'Remove star' : 'Star'}
            aria-label={email.starred ? 'Remove star' : 'Star'}
          >
            <Star className={`h-4 w-4 ${email.starred ? 'fill-vault-brass-400' : ''}`} />
          </button>
          {email.folder === 'trash' ? (
            <button
              onClick={() => onRestoreEmail && onRestoreEmail(email.id)}
              className={TOOLBAR_BUTTON}
              title="Restore from trash"
              aria-label="Restore from trash"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
          ) : (
            <button
              onClick={() => onDeleteEmail(email.id)}
              className={`${TOOLBAR_BUTTON} hover:!text-red-300`}
              title="Move to trash"
              aria-label="Move to trash"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          )}
          {email.folder !== 'blocked' && email.folder !== 'sent' && onBlockSender && (
            <button
              onClick={() => onBlockSender(email.senderEmail)}
              className={`${TOOLBAR_BUTTON} hover:!text-red-300`}
              title={`Block ${email.senderEmail}`}
              aria-label="Block sender"
            >
              <ShieldOff className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* View switch: the message, its plain text, or the encrypted form */}
        <div className="flex shrink-0 items-center rounded-lg bg-white/[0.04] p-0.5 ring-1 ring-inset ring-white/[0.05] max-[479px]:order-last max-[479px]:w-full" role="group" aria-label="View">
          {[['rendered', 'Message'], ['rawText', 'Text'], ['ciphertext', 'Encrypted']].map(([mode, label]) => (
            <button
              key={mode}
              onClick={() => setViewMode(mode)}
              aria-pressed={viewMode === mode}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors duration-150 max-[479px]:flex-1 ${
                viewMode === mode ? 'bg-white/[0.1] text-vault-text-100' : 'text-vault-text-400 hover:text-vault-text-100'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Main Mail Content */}
      <div className="email-viewer-content mx-auto w-full min-w-0 max-w-[860px] overflow-x-hidden px-4 pb-10 pt-6 sm:px-8">
        {/* Subject */}
        <div className="mb-1">
          <h1 className="min-w-0 max-w-full text-[22px] font-semibold leading-snug tracking-tight text-vault-text-100 [overflow-wrap:anywhere]">
            {isBlockedMessage ? 'Blocked message' : email.subject}
          </h1>
          <p className="mt-1.5 flex items-center gap-1.5 text-xs text-vault-text-400">
            <Lock className="h-3 w-3" />
            <span>{email.encryptionLevel || 'Encrypted'}</span>
            {threadMessages.length > 1 && <span className="text-vault-text-500">&middot; {threadMessages.length} messages</span>}
          </p>
        </div>

        {/* Chronological Conversation Thread Stack */}
        {(threadMessages.length > 0 ? threadMessages : [email]).map((msg, index) => {
          // Special "this is AnchorMail itself" treatment is only ever given to
          // mail the server really generated (trust === 'system'). A forged
          // message can copy a subject or an address, but not this.
          const isSystemMessage = msg.trust === 'system';
          const isSyncCodeEmail = isSystemMessage && (msg.subject || '').trim() === 'AnchorMail Account Sync Code';
          // The security team's own sender identity (see server.js's
          // security@ device-alert messages) - same "this is AnchorMail
          // itself talking to you" treatment as the sync code email, but red
          // instead of amber so a real warning doesn't blend in with routine
          // notices at a glance.
          const isSecurityAlertEmail = isSystemMessage && (msg.senderEmail || '').toLowerCase().trim() === 'security@anchormail.top';
          const msgAvatar = (isSyncCodeEmail || isSecurityAlertEmail) ? null : msg.senderAvatar;
          const isCurrentUser = msg.senderEmail?.toLowerCase() === currentUserEmail?.toLowerCase();
          const msgSenderName = isCurrentUser
            ? 'You'
            : (msg.senderName ? cleanSenderName(msg.senderName) : msg.senderEmail.split('@')[0]);
          // The official badge means the cryptographic check passed (or AnchorMail
          // itself generated the message) - never just that the address looks right.
          const isVerifiedSender = !isCurrentUser && isOfficialSender(msg);

          return (
            <article key={msg.id || index} className="min-w-0 max-w-full border-b border-white/[0.05] py-6 last:border-b-0">
              {/* Message Header */}
              <div className="grid min-w-0 grid-cols-[40px_minmax(0,1fr)] gap-x-3">
                <div className="row-start-1 shrink-0">
                  {isSecurityAlertEmail ? (
                    <div className="flex h-10 w-10 items-center justify-center rounded-full bg-red-500/15 text-red-300">
                      <ShieldAlert className="h-[18px] w-[18px]" />
                    </div>
                  ) : isSyncCodeEmail ? (
                    <div className="flex h-10 w-10 items-center justify-center rounded-full bg-vault-brass-400/15 text-vault-brass-300">
                      <ShieldCheck className="h-[18px] w-[18px]" />
                    </div>
                  ) : msgAvatar ? (
                    <img src={msgAvatar} alt="" className="h-10 w-10 rounded-full object-cover" />
                  ) : (
                    <div className={`flex h-10 w-10 items-center justify-center rounded-full text-sm font-semibold ${avatarTone(msg.senderEmail)}`}>
                      {initialsOf(msgSenderName)}
                    </div>
                  )}
                </div>
                <div className="row-start-1 flex min-w-0 items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 truncate text-[15px] font-semibold text-vault-text-100">{msgSenderName}</span>
                      {isVerifiedSender && (
                        <span
                          className={`flex shrink-0 items-center ${isSecurityAlertEmail ? 'text-red-300' : 'text-vault-brass-400'}`}
                          title="Official AnchorMail account"
                          aria-label="Official AnchorMail account"
                        >
                          {isSecurityAlertEmail ? <ShieldAlert className="h-3.5 w-3.5" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate text-[13px] text-vault-text-400">
                      {msg.senderEmail.includes('<') ? msg.senderEmail.match(/<([^>]+)>/)?.[1] || msg.senderEmail : msg.senderEmail}
                      <span className="text-vault-text-500"> &middot; to {isCurrentUser ? (msg.recipient || 'recipient') : 'me'}</span>
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-[13px] font-medium tabular-nums text-vault-text-300">{mailStamp(msg.timestamp, { withTime: true })}</p>
                  </div>
                </div>

                <TrustBanner
                  msg={msg}
                  accountEmail={currentUserEmail}
                  keyTrusted={trustedKeyMessageIds.has(msg.id)}
                  onKeyTrusted={() => setTrustedKeyMessageIds((prev) => new Set(prev).add(msg.id))}
                />

                {/* Message Content */}
                <div className="col-span-2 mt-4 min-w-0 sm:col-start-2">
                {isBlockedMessage ? (
                  <div className="flex items-center gap-3 rounded-xl bg-white/[0.04] p-4 text-sm text-vault-text-400">
                    <ShieldOff className="w-5 h-5 shrink-0 text-vault-text-500" />
                    <span>Content hidden — mail from <span className="text-vault-text-100 font-medium">{msg.senderEmail}</span> is blocked.</span>
                  </div>
                ) : viewMode === 'rawText' ? (
                <div className="email-copyable relative text-sm leading-relaxed text-vault-text-100 sm:text-base">
                  <div className="mb-2 flex items-center justify-between text-xs text-vault-text-500">
                    <span>Plain message text</span>
                    <button
                      onClick={() => handleCopyPayload(getPlainText(msg.htmlBody || msg.body))}
                      className="flex items-center gap-1 text-xs text-vault-brass-400 hover:underline"
                    >
                      {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copied ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <div className="min-w-0 max-w-full overflow-hidden space-y-2 whitespace-pre-wrap font-sans [overflow-wrap:anywhere]">
                    {getPlainText(msg.htmlBody || msg.body).split('\n').map((line, lineIndex) => (
                      <div key={lineIndex} className={line.trim().startsWith('>') ? 'ml-2 border-l-2 border-vault-line-700 pl-3 text-vault-text-400' : ''}>
                        {line || ' '}
                      </div>
                    ))}
                  </div>
                </div>
              ) : viewMode === 'ciphertext' ? (
                <div className="email-copyable relative space-y-2 rounded-xl bg-white/[0.04] p-4 font-mono text-xs text-vault-text-300">
                  <div className="flex items-center justify-between border-b border-white/[0.06] pb-2 text-vault-text-500">
                    <span>Encrypted message</span>
                    <button
                      onClick={() => handleCopyPayload(msg.body)}
                      className="flex items-center gap-1 text-xs text-vault-brass-400 hover:underline"
                    >
                      {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      {copied ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <p className="break-all leading-relaxed text-vault-text-400">
                    -----BEGIN ANCHOR ENCRYPTED MESSAGE-----<br/>
                    Comment: X25519 + AES-256-GCM<br/><br/>
                    {toSafeBase64(msg.body)}<br/><br/>
                    -----END ANCHOR ENCRYPTED MESSAGE-----
                  </p>
                </div>
              ) : (
                <div className={`email-message-body email-copyable min-w-0 max-w-full overflow-hidden text-vault-text-100 ${hasHtmlContent(msg) ? 'w-full' : 'w-fit'}`}>{renderMessageContent(msg)}</div>
              )}

              {/* Attachments for this specific message */}
              {!isBlockedMessage && msg.attachments && msg.attachments.length > 0 && (
                <div className="mt-6">
                  <h4 className="mb-2.5 flex items-center gap-1.5 text-xs font-medium text-vault-text-400">
                    <Paperclip className="h-3.5 w-3.5" />
                    {msg.attachments.length} {msg.attachments.length === 1 ? 'attachment' : 'attachments'}
                  </h4>
                  <div className="grid grid-cols-1 gap-2 min-[480px]:grid-cols-2">
                    {msg.attachments.map((att, attIdx) => (
                      <button
                        key={attIdx}
                        type="button"
                        onClick={() => handleDownloadAttachment(att)}
                        className="group flex items-center gap-3 rounded-xl bg-white/[0.04] p-3 text-left ring-1 ring-inset ring-white/[0.06] transition-colors duration-150 hover:bg-white/[0.07]"
                        title="Save attachment"
                      >
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-vault-text-300">
                          <FileText className="h-4 w-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-medium text-vault-text-100">{att.name}</span>
                          <span className="mt-0.5 block text-xs text-vault-text-500">{att.size || 'Attachment'}</span>
                        </span>
                        <Download className="h-4 w-4 shrink-0 text-vault-text-500 transition-colors group-hover:text-vault-text-100" />
                      </button>
                    ))}
                  </div>
                </div>
              )}
                </div>
              </div>
            </article>
          );
        })}

      </div>

      {/* Phishing Security Warning Modal */}
      <Modal
        open={Boolean(phishingModalUrl)}
        onClose={() => setPhishingModalUrl(null)}
        tone="warning"
        icon={ShieldAlert}
        title="Open this link?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setPhishingModalUrl(null)}>
              Cancel
            </Button>
            <Button onClick={handleConfirmOpenLink}>
              Open link
            </Button>
          </>
        }
      >
        <p className="leading-relaxed">
          This opens a website outside AnchorMail. Be careful with pages that ask for passwords or personal details.
        </p>
        <div className="mt-3 break-all rounded-lg bg-white/[0.04] p-3 font-mono text-xs text-vault-text-300 ring-1 ring-inset ring-white/[0.06]">
          {phishingModalUrl}
        </div>
        {linkPrivacyNote.removed.length > 0 && (
          <p className="mt-2 text-xs leading-relaxed text-vault-text-400">
            Removed {linkPrivacyNote.removed.length} tracking {linkPrivacyNote.removed.length === 1 ? 'parameter' : 'parameters'} ({linkPrivacyNote.removed.join(', ')}).
          </p>
        )}
        {linkPrivacyNote.tracked && (
          <p className="mt-2 text-xs leading-relaxed text-vault-text-400">
            This looks like a click-tracking link, so the sender will learn that you opened it.
          </p>
        )}
      </Modal>
    </div>
  );
}
