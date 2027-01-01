// Runs in an isolated world of the page. One expression: the host appends the request.
(function (request) {
  // Declared HTML semantics (autofill tokens), not guesses from names or labels.
  const SECRET_TOKENS = ['current-password', 'new-password', 'one-time-code'];
  const SELECTOR = 'a[href], button, input:not([type="hidden"]), textarea, select, summary, [contenteditable=""], [contenteditable="true"], [onclick], [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"], [role="option"], [role="combobox"], [role="textbox"]';
  const TEXT_LIMIT = 20000;
  const ELEMENT_LIMIT = 300;

  const clip = (value, limit) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
  const attribute = (element, name) => (element.getAttribute(name) || '').toLowerCase();

  // A 13 to 19 digit number with a valid Luhn check is a payment card number.
  function cardNumber(value) {
    const digits = String(value ?? '').replace(/[\s-]/g, '');
    if (!/^\d{13,19}$/.test(digits)) return false;
    let sum = 0;
    for (let i = 0; i < digits.length; i += 1) {
      let digit = Number(digits[digits.length - 1 - i]);
      if (i % 2 === 1) digit = digit * 2 > 9 ? digit * 2 - 9 : digit * 2;
      sum += digit;
    }
    return sum % 10 === 0;
  }

  function secret(element) {
    // The mark survives a "show password" switch that turns the field into text.
    if (element.hasAttribute('data-nano-secret')) return true;
    const masked = typeof getComputedStyle === 'function'
      && !['', 'none'].includes(getComputedStyle(element).webkitTextSecurity || 'none');
    const found = masked || attribute(element, 'type') === 'password'
      || attribute(element, 'autocomplete').split(/\s+/).some((token) => SECRET_TOKENS.includes(token) || token.startsWith('cc-'));
    if (found) element.setAttribute('data-nano-secret', '');
    return found;
  }

  function visible(element) {
    if (element.getClientRects().length === 0) return false;
    const style = getComputedStyle(element);
    return style.visibility !== 'hidden' && style.display !== 'none' && !element.closest('[inert]');
  }

  function all(root, selector, found) {
    for (const element of root.querySelectorAll(selector)) found.push(element);
    for (const host of root.querySelectorAll('*')) if (host.shadowRoot) all(host.shadowRoot, selector, found);
    return found;
  }

  function label(element) {
    const labelledBy = (element.getAttribute('aria-labelledby') || '').split(/\s+/)
      .map((id) => id && element.ownerDocument.getElementById(id)?.textContent).filter(Boolean).join(' ');
    const fromLabels = element.labels ? Array.from(element.labels, (item) => item.innerText).join(' ') : '';
    const inner = ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName) || element.isContentEditable ? '' : element.innerText;
    for (const text of [element.getAttribute('aria-label'), labelledBy, fromLabels, inner,
      element.getAttribute('placeholder'), element.getAttribute('title'), element.getAttribute('alt'),
      element.querySelector('img[alt]')?.getAttribute('alt'), element.getAttribute('name')]) {
      const clean = clip(text, 160);
      if (clean) return clean;
    }
    return '';
  }

  function describe(element, ref) {
    const tag = element.tagName.toLowerCase();
    const type = tag === 'input' ? attribute(element, 'type') || 'text' : undefined;
    const item = { ref, kind: element.getAttribute('role') || tag, type, label: label(element) };
    if (element.disabled) item.disabled = true;
    if (tag === 'a') item.href = String(element.href).slice(0, 300);
    if (type === 'checkbox' || type === 'radio') item.checked = element.checked;
    else if (secret(element)) item.secret = true;
    else if (['input', 'textarea', 'select'].includes(tag)) {
      if (!cardNumber(element.value)) item.value = clip(element.value, 200);
      else item.secret = true;
    }
    if (tag === 'select') item.options = Array.from(element.options).slice(0, 50).map((option) => clip(option.text, 80));
    return item;
  }

  function onScreen(element) {
    const box = element.getBoundingClientRect();
    return box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth;
  }

  // Past the limit, what is on screen comes first, so scrolling reaches every element.
  function listed() {
    const found = all(document, SELECTOR, []).filter(visible);
    if (found.length <= ELEMENT_LIMIT) return found;
    const near = [];
    const far = [];
    for (const element of found) (onScreen(element) ? near : far).push(element);
    return near.concat(far).slice(0, ELEMENT_LIMIT);
  }

  function read() {
    const refs = listed();
    globalThis.nanoAgent = { nonce: request.nonce, refs };
    const text = document.body?.innerText || '';
    return {
      ok: true,
      title: clip(document.title, 200),
      url: location.href,
      loading: document.readyState !== 'complete',
      text: text.slice(0, TEXT_LIMIT),
      truncated: text.length > TEXT_LIMIT,
      elements: refs.map((element, index) => describe(element, index + 1)),
      scroll: { y: Math.round(scrollY), height: document.documentElement.scrollHeight, viewport: innerHeight }
    };
  }

  const fail = (error) => ({ ok: false, error });

  function target() {
    const state = globalThis.nanoAgent;
    if (!state || state.nonce !== request.nonce) return undefined;
    const element = state.refs[request.ref - 1];
    return element && element.isConnected && visible(element) ? element : undefined;
  }

  // A file chooser is a system window: it would take the person's keyboard.
  function opensFiles(element) {
    const control = element.closest('label')?.control ?? element;
    return control.tagName === 'INPUT' && attribute(control, 'type') === 'file';
  }

  function click(element) {
    if (opensFiles(element)) return fail('File selection belongs to the person.');
    if (element.disabled) return fail('The element is disabled.');
    element.scrollIntoView({ block: 'center', inline: 'center' });
    // Pop-ups are blocked, so a new-tab link opens in this tab.
    const link = element.closest('a[target]');
    if (link) link.setAttribute('target', '_self');
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      const Kind = type.startsWith('pointer') ? PointerEvent : MouseEvent;
      element.dispatchEvent(new Kind(type, { bubbles: true, composed: true, cancelable: true, button: 0 }));
    }
    element.click();
    return { ok: true };
  }

  function type(element) {
    if (secret(element) || cardNumber(element.value) || cardNumber(request.text)) {
      return fail('Passwords, payment details and verification codes are filled by the person.');
    }
    const tag = element.tagName;
    if (element.disabled || element.readOnly) return fail('The field cannot be edited.');
    if (tag === 'SELECT') {
      const option = Array.from(element.options).find((item) => item.text.trim() === request.text || item.value === request.text);
      if (!option) return fail('There is no such option.');
      element.value = option.value;
    } else if (tag === 'TEXTAREA' || (tag === 'INPUT' && !['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(attribute(element, 'type')))) {
      const prototype = tag === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(element, request.text);
    } else if (element.isContentEditable) {
      element.textContent = request.text;
    } else {
      return fail('This element does not take text.');
    }
    element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    if (request.submit) {
      if (element.form) element.form.requestSubmit();
      else for (const name of ['keydown', 'keypress', 'keyup']) {
        element.dispatchEvent(new KeyboardEvent(name, { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
      }
    }
    return { ok: true };
  }

  function scroll() {
    if (request.ref) {
      const element = target();
      if (!element) return fail('stale');
      element.scrollIntoView({ block: 'center' });
      return { ok: true };
    }
    const step = Math.round(innerHeight * 0.8) * (request.direction === 'up' ? -1 : 1);
    const before = scrollY;
    scrollBy(0, step);
    if (scrollY === before) {
      // Applications often scroll an inner panel instead of the window.
      const panel = all(document, '*', [])
        .filter((item) => item.scrollHeight > item.clientHeight && ['auto', 'scroll'].includes(getComputedStyle(item).overflowY))
        .sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
      if (panel) panel.scrollBy(0, step);
    }
    return { ok: true };
  }

  // Hides secret values for the duration of a screenshot.
  function mask(on) {
    if (on) {
      globalThis.nanoMasked = all(document, 'input, textarea', [])
        .filter((element) => secret(element) || cardNumber(element.value))
        .map((element) => [element, element.style.visibility]);
      for (const [element] of globalThis.nanoMasked) element.style.setProperty('visibility', 'hidden', 'important');
    } else {
      // A new document has no mask: the screenshot may show its secrets.
      if (!globalThis.nanoMasked) return fail('page-changed');
      for (const [element, previous] of globalThis.nanoMasked) element.style.visibility = previous;
      delete globalThis.nanoMasked;
    }
    return { ok: true };
  }

  // Back/Forward may restore the entire isolated world from the page cache.
  // Retire its handles before suspension, including for the first document
  // if the world was registered after document-start.
  if (!globalThis.nanoPageGuard && typeof globalThis.addEventListener === 'function') {
    globalThis.nanoPageGuard = true;
    globalThis.addEventListener('pagehide', () => {
      delete globalThis.nanoAgent;
      if (globalThis.nanoMasked) mask(false);
    }, true);
  }

  function act() {
    if (request.op === 'read') return read();
    if (request.op === 'mask' || request.op === 'unmask') return mask(request.op === 'mask');
    if (request.op === 'scroll') return scroll();
    const element = target();
    if (!element) return fail('stale');
    return request.op === 'click' ? click(element) : type(element);
  }

  return JSON.stringify(act());
})
