const FORMATS = ['audio/webm;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4'];
const FIELDS = 'textarea[data-field], input[type="text"][data-field], [data-other], [data-note-field]';
const NAVIGATION_PROMPT = new Set(['permission', 'recording']);

export function setupSpeech({ base, root, tr }) {
  const format = window.isSecureContext && navigator.mediaDevices?.getUserMedia
    && FORMATS.find(type => window.MediaRecorder?.isTypeSupported?.(type));
  const status = document.querySelector('#speechStatus');
  const retry = document.querySelector('#speechRetry');
  const reset = document.querySelector('#speechReset');
  const mounts = new Map();
  const undo = new Map();
  const dialog = node('dialog', 'speech-dialog');
  const title = node('h2');
  title.id = 'speechNavigationTitle';
  dialog.setAttribute('aria-labelledby', title.id);
  document.body.append(dialog);

  let available = false;
  let closed = false;
  let checking = false;
  let probe;
  let active;
  let first = true;

  function node(tag, className = '', text = '') {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  }

  function button(key, action) {
    const control = node('button', 'btn ghost', tr(key));
    control.type = 'button';
    control.addEventListener('click', action);
    return control;
  }

  function key(field) {
    const kind = field.hasAttribute('data-other') ? 'other'
      : field.hasAttribute('data-note-field') ? 'note' : 'answer';
    return JSON.stringify([field.closest('[data-qid]')?.dataset.qid, kind]);
  }

  function cleanupAudio(session) {
    clearTimeout(session.deadline);
    clearInterval(session.ticker);
    session.stream?.getTracks().forEach(track => track.stop());
    session.stream = undefined;
    session.audio?.close().catch(() => {});
    session.audio = undefined;
  }

  function cancel(redraw = true) {
    if (!active) return;
    const session = active;
    active = undefined;
    if (dialog.open) dialog.close();
    session.request?.abort();
    if (session.recorder?.state === 'recording') session.recorder.stop();
    cleanupAudio(session);
    session.chunks = [];
    if (redraw) draw(mounts.get(session.key));
  }

  function sync() {
    const visible = new Set();
    if (available && format && !closed) {
      for (const field of root.querySelectorAll(FIELDS)) {
        if (field.closest('[hidden], [inert]')) continue;
        const id = key(field);
        visible.add(id);
        const old = mounts.get(id);
        if (old?.field === field) continue;
        old?.box.remove();
        const box = node('div', 'speech-field');
        (field.closest('.ta-wrap') || field).after(box);
        const mount = { box, field, id };
        mounts.set(id, mount);
        if (undo.has(id) && undo.get(id).inserted !== field.value) undo.delete(id);
        draw(mount);
      }
    }
    for (const [id, mount] of mounts) {
      if (visible.has(id)) continue;
      mount.box.remove();
      mounts.delete(id);
    }
    if (active && !visible.has(active.key)) cancel(false);
  }

  root.addEventListener('input', event => {
    const field = event.target;
    if (!field.matches(FIELDS)) return;
    const id = key(field);
    const mount = mounts.get(id);
    const populated = Boolean(field.value.trim());
    if (undo.delete(id) || (active?.key === id && active.phase === 'draft' && mount?.populated !== populated)) draw(mount);
  });

  const observer = new MutationObserver(sync);
  observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'inert'] });

  async function check(method = 'GET') {
    if (checking || closed) return;
    checking = true;
    retry.disabled = reset.disabled = true;
    status.textContent = tr('speech.checking');
    probe = new AbortController();
    try {
      const response = await fetch(base + '/api/speech' + (method === 'POST' ? '/reset' : ''), {
        method, signal: probe.signal,
      });
      if (!response.ok) throw new Error();
      const { speech } = await response.json();
      if (closed) return;
      available = speech.available === true;
      status.textContent = tr(available
        ? (format ? 'speech.ready' : 'speech.browserUnavailable')
        : 'speech.' + (speech.reason || 'probe_failed'));
      reset.hidden = speech.installationPreference !== 'declined';
      if (method === 'POST' && reset.hidden) status.textContent += ' ' + tr('speech.offerAllowed');
    } catch {
      if (!closed) {
        available = false;
        status.textContent = tr('speech.checkFailed');
      }
    } finally {
      checking = false;
      retry.disabled = reset.disabled = closed;
      sync();
    }
  }

  function draw(mount, focus = false) {
    if (!mount) return;
    const { box, field, id } = mount;
    const session = active?.key === id ? active : undefined;
    const hadFocus = box.contains(document.activeElement);
    const message = node('span', 'speech-message');
    message.setAttribute('role', 'status');
    if (!session || session.phase === 'error') {
      const record = button('speech.record', () => start(mount));
      if (field.hasAttribute('data-note-field')) record.setAttribute('aria-label', tr('speech.recordNote'));
      if (field.hasAttribute('data-other')) record.setAttribute('aria-label', tr('speech.recordOther'));
      box.replaceChildren(record, message);
      if (session) message.textContent = tr(session.message);
      const change = undo.get(id);
      if (change) box.append(button('speech.undo', () => {
        undo.delete(id);
        if (field.value === change.inserted) write(field, change.before);
        draw(mount, true);
      }));
    } else if (session.phase === 'permission') {
      box.replaceChildren(message, button('speech.cancel', () => cancel()));
      message.textContent = tr('speech.permission');
    } else if (session.phase === 'recording') {
      const indicator = node('span', 'speech-recording');
      indicator.setAttribute('aria-hidden', 'true');
      const timer = node('span', 'speech-timer');
      timer.setAttribute('aria-hidden', 'true');
      const meter = node('meter', 'speech-meter');
      meter.max = 0.25;
      meter.setAttribute('aria-hidden', 'true');
      const warning = node('span', 'speech-warning');
      warning.setAttribute('role', 'status');
      box.replaceChildren(indicator, message, timer, meter, button('speech.stop', () => stop(session)),
        button('speech.cancel', () => cancel()), warning);
      message.textContent = tr('speech.recording');
      session.widgets = { timer, meter, warning };
      updateRecording(session);
    } else if (session.phase === 'processing') {
      box.replaceChildren(message, button('speech.cancel', () => cancel()));
      message.textContent = tr(session.first ? 'speech.processingFirst' : 'speech.processing');
    } else {
      const label = node('label', 'speech-draft', tr('speech.draft'));
      const input = node('textarea', 'ta');
      input.rows = 3;
      input.value = session.draft;
      input.addEventListener('input', () => { session.draft = input.value; });
      label.append(input);
      const populated = Boolean(field.value.trim());
      mount.populated = populated;
      const apply = button(populated ? 'speech.append' : 'speech.insert', () => applyDraft(session, false));
      box.replaceChildren(label, apply);
      if (populated) box.append(button('speech.replace', () => applyDraft(session, true)));
      box.append(button('speech.cancel', () => cancel()));
    }
    if (focus || hadFocus) box.querySelector('button')?.focus();
  }

  async function start(mount) {
    if (active && NAVIGATION_PROMPT.has(active.phase)) {
      guard(() => start(mount));
      return;
    }
    cancel();
    const session = { key: mount.id, phase: 'permission', chunks: [], size: 0 };
    active = session;
    draw(mount, true);
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      const reason = error.name === 'NotAllowedError' ? 'speech.permissionDenied'
        : error.name === 'NotFoundError' ? 'speech.noMicrophone' : 'speech.recordingError';
      fail(session, reason);
      return;
    }
    if (active !== session) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    session.stream = stream;
    try {
      session.recorder = new MediaRecorder(stream, { mimeType: format });
      session.recorder.addEventListener('dataavailable', event => {
        if (active !== session || !event.data.size) return;
        session.size += event.data.size;
        if (session.size > 8 * 1024 * 1024) return fail(session, 'speech.audio_too_large');
        session.chunks.push(event.data);
      });
      session.recorder.addEventListener('stop', () => {
        if (active !== session) return;
        if (session.phase === 'processing') void transcribe(session);
        else fail(session, 'speech.recordingError');
      });
      session.recorder.addEventListener('error', () => fail(session, 'speech.recordingError'));
      session.recorder.start(250);
    } catch {
      fail(session, 'speech.recordingError');
      return;
    }
    try {
      session.audio = new (window.AudioContext || window.webkitAudioContext)();
      session.analyser = session.audio.createAnalyser();
      session.analyser.fftSize = 256;
      session.samples = new Uint8Array(session.analyser.fftSize);
      session.audio.createMediaStreamSource(stream).connect(session.analyser);
      void session.audio.resume().catch(() => {});
    } catch { /* Recording can continue if the browser blocks audio analysis. */ }
    session.phase = 'recording';
    session.started = performance.now();
    session.ticker = setInterval(() => updateRecording(session), 100);
    session.deadline = setTimeout(() => stop(session), 120_000);
    draw(mounts.get(session.key), true);
  }

  function updateRecording(session) {
    const { timer, meter, warning } = session.widgets;
    const seconds = Math.min(120, Math.floor((performance.now() - session.started) / 1000));
    const time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
    if (timer.textContent !== time) timer.textContent = time;
    if (seconds >= 110 && !warning.textContent) warning.textContent = tr('speech.warning');
    meter.hidden = !session.analyser;
    if (session.analyser) {
      session.analyser.getByteTimeDomainData(session.samples);
      const sum = session.samples.reduce((acc, sample) => acc + ((sample - 128) / 128) ** 2, 0);
      meter.value = Math.sqrt(sum / session.samples.length);
    }
  }

  function stop(session) {
    if (active !== session || session.phase !== 'recording') return;
    session.phase = 'processing';
    session.first = first;
    first = false;
    draw(mounts.get(session.key), true);
    session.recorder.stop();
    cleanupAudio(session);
  }

  function fail(session, message) {
    if (active !== session) return;
    cancel(false);
    active = { key: session.key, phase: 'error', message };
    draw(mounts.get(session.key));
  }

  async function transcribe(session) {
    const blob = new Blob(session.chunks, { type: session.recorder.mimeType || format });
    session.chunks = [];
    if (!blob.size) return fail(session, 'speech.no_speech');
    const request = new AbortController();
    session.request = request;
    try {
      const response = await fetch(base + '/api/speech/transcribe', {
        method: 'POST', body: blob, signal: request.signal,
      });
      const result = await response.json();
      if (active !== session) return;
      if (!response.ok) return fail(session, 'speech.' + (result.error || 'transcription_failed'));
      if (typeof result.text !== 'string' || !result.text.trim()) return fail(session, 'speech.no_speech');
      session.draft = result.text;
      session.phase = 'draft';
      draw(mounts.get(session.key));
    } catch {
      fail(session, 'speech.transcription_failed');
    }
  }

  function write(field, value) {
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function applyDraft(session, replace) {
    if (active !== session) return;
    const mount = mounts.get(session.key);
    if (!mount || !root.contains(mount.field) || mount.field.closest('[hidden], [inert]')) return cancel();
    const { field } = mount;
    const before = field.value;
    const multiline = field.tagName === 'TEXTAREA';
    const draft = session.draft.trim();
    if (!draft) return;
    const text = multiline ? draft : draft.replace(/\s*\r?\n\s*/g, ' ');
    cancel(false);
    write(field, replace || !before.trim() ? text : before + (multiline ? '\n' : ' ') + text);
    undo.set(session.key, { before, inserted: field.value });
    draw(mount, true);
  }

  function guard(navigate) {
    if (!active || !NAVIGATION_PROMPT.has(active.phase)) return false;
    if (dialog.open) return true;
    const session = active;
    title.textContent = tr('speech.navigate');
    dialog.replaceChildren(title, button('speech.stay', () => dialog.close()));
    if (session.phase === 'recording') dialog.append(button('speech.stopAndProcess', () => {
      dialog.close();
      stop(session);
    }));
    dialog.append(button('speech.discardAndLeave', () => {
      dialog.close();
      cancel();
      navigate();
    }));
    dialog.showModal();
    return true;
  }

  function close() {
    closed = true;
    probe?.abort();
    observer.disconnect();
    undo.clear();
    cancel(false);
    sync();
    retry.disabled = reset.disabled = true;
  }

  retry.addEventListener('click', () => void check());
  reset.addEventListener('click', () => void check('POST'));
  window.addEventListener('pagehide', () => cancel());
  return {
    check, close, guard, supported: Boolean(format),
    get busy() { return Boolean(active && active.phase !== 'error'); },
  };
}
