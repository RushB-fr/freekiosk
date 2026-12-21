/* eslint-env browser */
// Injected at document start, before feature detection in the site's first script.
(function () {
  'use strict';
  const bridge = window.FreeKioskNfc;
  if (!bridge || window !== window.top || !window.isSecureContext ||
      location.protocol !== 'https:') return;

  const readers = new Map();
  let session = 0;
  let scanning = false;
  // Some WebViews expose a native constructor but always deny NFC without a prompt.
  // This script runs only for an opted-in origin. Keep every other permission native.
  const permission = new EventTarget();
  const permissionQueries = [];
  let granted = false;
  Object.defineProperties(permission, {
    name: {value: 'nfc'},
    state: {get: () => granted ? 'granted' : 'prompt'},
  });
  if (navigator.permissions) {
    const query = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = descriptor => {
      if (!descriptor || descriptor.name !== 'nfc') return query(descriptor);
      if (granted) return Promise.resolve(permission);
      return new Promise(resolve => {
        permissionQueries.push(resolve);
        if (permissionQueries.length === 1) bridge.postMessage('permission');
      });
    };
  }

  function setGranted(value) {
    if (granted === value) return;
    granted = value;
    const event = new Event('change');
    permission.dispatchEvent(event);
    if (typeof permission.onchange === 'function') permission.onchange(event);
  }

  function decodeRecord({tnf, type, id, payload, url}) {
    let bytes = Uint8Array.from(atob(payload), c => c.charCodeAt(0));
    const record = {id, recordType: 'unknown', mediaType: null, encoding: null, lang: null};
    if (tnf === 0) {
      record.recordType = 'empty';
    } else if (tnf === 1 && type === 'T') {
      // NFC Text RTD uses the low six bits for the language length and the high bit for UTF-16.
      const status = bytes[0];
      const length = status % 64;
      if (!bytes.length || bytes.length < 1 + length) throw new Error('Truncated text record');
      record.recordType = 'text';
      record.encoding = status >= 128 ? 'utf-16' : 'utf-8';
      record.lang = new TextDecoder().decode(bytes.subarray(1, 1 + length));
      bytes = bytes.subarray(1 + length);
    } else if (tnf === 1 && type === 'U') {
      record.recordType = 'url';
      bytes = new TextEncoder().encode(url);
    } else if (tnf === 2) {
      record.recordType = 'mime';
      record.mediaType = type;
    } else if (tnf === 3) {
      record.recordType = 'absolute-url';
      bytes = new TextEncoder().encode(type);
    } else if (tnf === 4) {
      record.recordType = type;
    }
    record.data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return record;
  }

  function remove(reader, error) {
    const entry = readers.get(reader);
    if (!entry) return;
    readers.delete(reader);
    if (entry.signal) entry.signal.removeEventListener('abort', entry.abort);
    if (error) entry.reject(error);
    if (!readers.size) {
      scanning = false;
      bridge.postMessage('stop:' + session);
    }
  }

  class NDEFReader extends EventTarget {
    async scan({signal} = {}) {
      if (signal && signal.aborted) throw signal.reason || new DOMException('Aborted', 'AbortError');
      if (readers.has(this)) throw new DOMException('Already scanning', 'InvalidStateError');
      if (document.hidden) throw new DOMException('Page hidden', 'NotAllowedError');
      await new Promise((resolve, reject) => {
        const abort = () => remove(this, signal.reason || new DOMException('Aborted', 'AbortError'));
        if (signal) signal.addEventListener('abort', abort, {once: true});
        readers.set(this, {resolve, reject, signal, abort});
        if (scanning) resolve();
        else if (readers.size === 1) {
          // Without a gesture the native side can only reuse a saved permission.
          const command = navigator.userActivation.isActive ? 'scan:' : 'resume:';
          bridge.postMessage(command + ++session);
        }
      });
    }

    get onreading() { return this._reading || null; }
    set onreading(handler) {
      if (this._reading) this.removeEventListener('reading', this._reading);
      this._reading = typeof handler === 'function' ? handler : null;
      if (this._reading) this.addEventListener('reading', this._reading);
    }

    get onreadingerror() { return this._error || null; }
    set onreadingerror(handler) {
      if (this._error) this.removeEventListener('readingerror', this._error);
      this._error = typeof handler === 'function' ? handler : null;
      if (this._error) this.addEventListener('readingerror', this._error);
    }
  }

  bridge.onmessage = ({data}) => {
    const event = JSON.parse(data);
    if (event.type === 'permission') {
      setGranted(event.granted);
      for (const resolve of permissionQueries.splice(0)) resolve(permission);
      return;
    }
    if (event.id !== session || !readers.size) return;
    if (event.error) {
      const error = new DOMException('NFC scan failed', event.error);
      for (const reader of Array.from(readers.keys())) {
        if (scanning) reader.dispatchEvent(new Event('readingerror'));
        remove(reader, error);
      }
    } else if (event.type === 'started') {
      scanning = true;
      for (const entry of readers.values()) entry.resolve();
    } else if (scanning && !document.hidden) {
      for (const reader of Array.from(readers.keys())) {
        if (!readers.has(reader)) continue;
        let reading = new Event('readingerror');
        if (event.type === 'reading') {
          try {
            const records = event.records.map(decodeRecord);
            reading = Object.assign(new Event('reading'), {
              serialNumber: event.serialNumber, message: {records},
            });
          } catch (_) {
            // Unreadable payload: report the error and keep polling for the next tag.
          }
        }
        reader.dispatchEvent(reading);
      }
    }
  };

  window.addEventListener('pagehide', () => {
    for (const reader of readers.keys()) remove(reader, new DOMException('Page hidden', 'AbortError'));
  });
  window.NDEFReader = NDEFReader;
})();
