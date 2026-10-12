/**
 * Scripts evaluated inside the application page. They are plain strings (not
 * serialised functions) so that no bundler helper leaks into the page, and
 * they only read the DOM and tag elements with data attributes: page content
 * never flows back into anything that is executed.
 */

/** Finds the application form's controls and actions, tagging each so it can be targeted later. */
export const EXTRACT_SCRIPT = String.raw`(() => {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  const text = (el) => (el ? (el.innerText || el.textContent || '') : '').replace(/\s+/g, ' ').trim();

  const sectionHidden = (el) => {
    for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
      const s = getComputedStyle(node);
      if (s.display === 'none' || s.visibility === 'hidden') return true;
    }
    return false;
  };

  // Tags from an earlier step would collide with this step's numbering.
  for (const el of Array.from(document.querySelectorAll('[data-ja-field], [data-ja-action]'))) {
    el.removeAttribute('data-ja-field');
    el.removeAttribute('data-ja-action');
  }

  let scope = document.body;
  let best = 0;
  for (const f of Array.from(document.querySelectorAll('form'))) {
    const n = f.querySelectorAll('input:not([type=hidden]), textarea, select').length;
    if (n > best) { best = n; scope = f; }
  }

  // Text of a label without the text of any control nested inside it
  // (a <select> inside a <label> would otherwise contribute all its options).
  const ownText = (labelEl) => {
    const copy = labelEl.cloneNode(true);
    for (const child of Array.from(copy.querySelectorAll('select, textarea, input, button, option'))) child.remove();
    return (copy.textContent || '').replace(/\s+/g, ' ').trim();
  };

  // The question a control belongs to, found by walking up to the nearest
  // label-like element that is not the control's own label.
  const questionAbove = (el) => {
    let node = el.parentElement;
    for (let depth = 0; node && node !== scope && depth < 6; depth++, node = node.parentElement) {
      for (const cand of Array.from(node.querySelectorAll('legend, [class*="label" i], [class*="question" i], h3, h4, h5'))) {
        if (cand.contains(el) || cand.tagName === 'LABEL' && cand.querySelector('input, select, textarea')) continue;
        const t = ownText(cand);
        if (t) return t.slice(0, 300);
      }
    }
    return '';
  };

  const labelFor = (el) => {
    const parts = [];
    if (el.id) {
      const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (l) parts.push(ownText(l));
    }
    const wrap = el.closest('label');
    if (wrap) parts.push(ownText(wrap));
    const lb = el.getAttribute('aria-labelledby');
    if (lb) parts.push(lb.split(/\s+/).map((id) => text(document.getElementById(id))).join(' ').trim());
    const al = el.getAttribute('aria-label');
    if (al) parts.push(al.trim());
    if (!parts.some(Boolean)) {
      let node = el.parentElement;
      let depth = 0;
      while (node && node !== scope && depth < 4 && !parts.some(Boolean)) {
        const cand = node.querySelector('label, legend, [class*="label"], [class*="question"]');
        if (cand && !cand.contains(el)) parts.push(text(cand));
        node = node.parentElement;
        depth++;
      }
    }
    if (!parts.some(Boolean) && el.placeholder) parts.push(el.placeholder);
    return (parts.find(Boolean) || '').slice(0, 300);
  };

  const groupLabel = (el) => {
    const fs = el.closest('fieldset');
    if (fs) {
      const lg = fs.querySelector('legend');
      if (lg) return text(lg).slice(0, 300);
    }
    const grp = el.closest('[role=radiogroup],[role=group]');
    if (grp) {
      const lb = grp.getAttribute('aria-labelledby');
      if (lb) return text(document.getElementById(lb)).slice(0, 300);
      const al = grp.getAttribute('aria-label');
      if (al) return al.slice(0, 300);
    }
    return questionAbove(el);
  };

  const isRequired = (el, label) =>
    el.required || el.getAttribute('aria-required') === 'true' || /[*✱]\s*$|\(required\)/i.test(label);

  const fields = [];
  const groups = new Map();
  let n = 0;
  for (const el of Array.from(scope.querySelectorAll('input, textarea, select'))) {
    const type = (el.getAttribute('type') || el.tagName).toLowerCase();
    if (['hidden', 'submit', 'button', 'reset', 'image', 'search'].includes(type)) continue;
    // Custom dropdowns keep a hidden twin input purely for validation. It is not
    // a field of its own, but it does say the question above it is required.
    if (type !== 'file' && el.getAttribute('aria-hidden') === 'true') {
      if (el.required && fields.length) fields[fields.length - 1].required = true;
      continue;
    }
    // Upload inputs are often hidden behind a styled button, so the input itself
    // may be invisible. It still has to sit in a part of the form that is shown.
    if (type === 'file' ? sectionHidden(el) : !visible(el)) continue;
    if (el.disabled || el.readOnly) continue;

    if (type === 'radio' || type === 'checkbox') {
      const optLabel = labelFor(el);
      const gl = groupLabel(el);
      const key = type + ':' + (el.name || 'anon' + n);
      let g = groups.get(key);
      if (!g) {
        g = { id: 'f' + n++, label: gl || optLabel, type, required: false, name: el.name || '', options: [] };
        groups.set(key, g);
        fields.push(g);
      }
      const optId = g.id + '_' + g.options.length;
      el.setAttribute('data-ja-field', optId);
      g.options.push({ value: optId, label: optLabel || el.value || '' });
      if (isRequired(el, gl || optLabel)) g.required = true;
      continue;
    }

    const id = 'f' + n++;
    el.setAttribute('data-ja-field', id);
    const label = labelFor(el);
    let kind = 'text';
    if (el.tagName === 'TEXTAREA') kind = 'textarea';
    else if (el.tagName === 'SELECT') kind = 'select';
    else if (type === 'file') kind = 'file';
    else if (el.getAttribute('role') === 'combobox' || el.getAttribute('aria-autocomplete') === 'list') kind = 'combobox';
    else if (['email', 'tel', 'url', 'number', 'date'].includes(type)) kind = type;
    const f = { id, label, type: kind, required: isRequired(el, label), name: el.name || el.id || '', options: [], accept: el.getAttribute('accept') || '' };
    if (kind === 'select') {
      f.options = Array.from(el.options).filter((o) => o.value !== '').map((o) => ({ value: o.value, label: text(o) }));
    }
    fields.push(f);
  }

  const actions = [];
  let bi = 0;
  const candidates = Array.from(scope.querySelectorAll('button, input[type=submit], [role=button], a[role=button]'));
  if (scope !== document.body && scope.id) {
    candidates.push(...Array.from(document.querySelectorAll('button[form="' + CSS.escape(scope.id) + '"]')));
  }
  for (const b of candidates) {
    if (!visible(b) || b.disabled || b.getAttribute('aria-disabled') === 'true') continue;
    const t = (text(b) || b.value || b.getAttribute('aria-label') || '').slice(0, 80);
    if (!t) continue;
    const id = 'b' + bi++;
    b.setAttribute('data-ja-action', id);
    actions.push({ id, text: t, submitType: (b.getAttribute('type') || '').toLowerCase() === 'submit' });
  }

  return { fields, actions, formFound: scope !== document.body };
})()`;

/** Reads signals about the page's state: bot checks, login walls, closed listings, confirmations, errors. */
export const DETECT_SCRIPT = String.raw`(() => {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0';
  };
  const any = (sel) => Array.from(document.querySelectorAll(sel)).some(visible);
  const body = (document.body ? document.body.innerText || '' : '').replace(/\s+/g, ' ').trim();
  const lower = body.toLowerCase();

  let captcha = 'none';
  if (
    document.querySelector('.grecaptcha-badge, script[src*="recaptcha"], script[src*="hcaptcha"], script[src*="turnstile"], [data-sitekey]')
  ) captcha = 'invisible';
  if (
    any('iframe[src*="recaptcha/api2/anchor"], iframe[src*="recaptcha/enterprise/anchor"], iframe[src*="recaptcha/api2/bframe"], iframe[src*="recaptcha/enterprise/bframe"]') ||
    any('iframe[src*="hcaptcha.com"]') ||
    any('iframe[src*="challenges.cloudflare.com"], .cf-turnstile') ||
    any('.g-recaptcha:not(.grecaptcha-badge) iframe, [class*="captcha" i] iframe') ||
    /verify (that )?you('| a)re (a )?human|are you a robot|unusual traffic|complete the (security check|captcha)|checking your browser|press and hold/i.test(body)
  ) captcha = 'challenge';

  const loginWall =
    any('input[type=password]') ||
    /(sign in|log in|create an account|register) to (apply|continue)/i.test(body);

  const closed = /no longer accepting applications|position has been filled|job (is|has been) (no longer available|closed|removed)|this (job|position|posting|role) (has expired|is no longer|is closed|has been closed)|posting (has )?expired|job not found|page not found/i.test(
    body.slice(0, 1500),
  );

  const confirmPattern = /thank you for (applying|your application|your interest)|thanks for applying|application (has been|was|is) (successfully )?(received|submitted|sent)|we('ve| have) received your application|successfully (submitted|applied)|your application (has been|was) (received|submitted|sent)/i;
  const m = body.match(confirmPattern);
  let confirmationText = '';
  if (m) {
    const at = m.index || 0;
    confirmationText = body.slice(Math.max(0, at - 60), at + 240);
  }
  const ref = body.match(/(?:application|reference|confirmation|tracking)\s*(?:id|number|no\.?|#|code)\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{4,30})/i);

  const errors = [];
  for (const el of Array.from(document.querySelectorAll('[role=alert], [aria-live=assertive], .error, .errors, .field-error, .invalid-feedback, [class*="error-message"], [class*="errorMessage"], [id$="-error"]'))) {
    if (!visible(el)) continue;
    const t = (el.innerText || '').replace(/\s+/g, ' ').trim();
    if (t && t.length < 300 && !errors.includes(t)) errors.push(t);
  }
  const invalid = document.querySelectorAll('[aria-invalid="true"], :invalid:not(form):not(fieldset)').length;

  return {
    captcha,
    loginWall,
    closed,
    confirmed: Boolean(m),
    confirmationText,
    reference: ref ? ref[1] : null,
    errors: errors.slice(0, 10),
    invalidCount: invalid,
    url: location.href,
    title: document.title,
  };
})()`;

export type ExtractedForm = {
  fields: {
    id: string;
    label: string;
    type: string;
    required: boolean;
    name: string;
    options: { value: string; label: string }[];
    accept?: string;
  }[];
  actions: { id: string; text: string; submitType: boolean }[];
  formFound: boolean;
};

export type PageSignals = {
  captcha: "none" | "invisible" | "challenge";
  loginWall: boolean;
  closed: boolean;
  confirmed: boolean;
  confirmationText: string;
  reference: string | null;
  errors: string[];
  invalidCount: number;
  url: string;
  title: string;
};
