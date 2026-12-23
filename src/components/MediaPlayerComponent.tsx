/**
 * FreeKiosk - Media Player Component
 * Full-screen media player using WebView for video/image playlists
 * Supports: video (MP4, WebM, OGG), images (JPG, PNG, GIF, WebP, SVG)
 * Features: auto-play, loop, shuffle, transitions, optional controls
 */

import React, { useRef, useMemo, useCallback } from 'react';
import { View, StyleSheet, Text, TouchableOpacity } from 'react-native';
import { WebView } from 'react-native-webview';
import Icon from './Icon';
import type { MediaItem, MediaFitMode } from '../types/mediaPlayer';
import { useTranslation } from 'react-i18next';
import { useCachedMediaItems } from '../utils/useCachedMediaItems';

interface MediaPlayerComponentProps {
  items: MediaItem[];
  autoPlay: boolean;
  loop: boolean;
  shuffle: boolean;
  imageDuration: number;
  showControls: boolean;
  fitMode: MediaFitMode;
  backgroundColor: string;
  /** With the Contain fit mode, fill the bars around an image with a blurred copy of it (#270) */
  blurFill?: boolean;
  transitionEnabled: boolean;
  transitionDuration: number;
  muteVideo: boolean;
  /** Play from files kept on the device, so a network drop does not stop the playlist */
  cacheOffline?: boolean;
  /** Largest the cache may grow, in megabytes */
  cacheLimitMb?: number;
  /** No error text on screen, and an item that does not load or freezes is skipped */
  unattended?: boolean;
  /** Files of the other playlists of a schedule, kept on the device ahead of their time */
  prefetchItems?: MediaItem[];
  /** Nothing to play is a blank screen, not a help text (a schedule with nothing due) */
  emptyIsBlank?: boolean;
  onUserInteraction?: (event?: { isTap?: boolean; x?: number; y?: number }) => void;
}

const MediaPlayerComponent: React.FC<MediaPlayerComponentProps> = ({
  items: configuredItems,
  autoPlay,
  loop,
  shuffle,
  imageDuration,
  showControls,
  fitMode,
  backgroundColor,
  blurFill = false,
  transitionEnabled,
  transitionDuration,
  muteVideo,
  cacheOffline = false,
  cacheLimitMb,
  unattended = false,
  prefetchItems,
  emptyIsBlank = false,
  onUserInteraction,
}) => {
  const { t } = useTranslation();
  const webViewRef = useRef<WebView>(null);
  // With the cache off this is the playlist as configured, ready at once
  const { items, ready } = useCachedMediaItems(configuredItems, cacheOffline, cacheLimitMb, prefetchItems);

  const htmlContent = useMemo(() => {
    if (!items || items.length === 0) {
      return generateEmptyHTML(backgroundColor);
    }
    return generatePlayerHTML({
      items,
      autoPlay,
      loop,
      shuffle,
      imageDuration,
      showControls,
      fitMode,
      backgroundColor,
      blurFill,
      transitionEnabled,
      transitionDuration,
      muteVideo,
      unattended,
    });
  }, [items, autoPlay, loop, shuffle, imageDuration, showControls, fitMode, backgroundColor, blurFill, transitionEnabled, transitionDuration, muteVideo, unattended]);

  const handleMessage = useCallback((event: any) => {
    try {
      const data = JSON.parse(event.nativeEvent.data);
      if (data.type === 'interaction' && onUserInteraction) {
        onUserInteraction({ isTap: true, x: data.x, y: data.y });
      }
    } catch {
      // ignore
    }
  }, [onUserInteraction]);

  // Waiting for what is on the device (a few milliseconds): nothing to show yet, and no
  // start from a URL that the cache is about to replace
  if (!ready) {
    return <View style={[styles.container, { backgroundColor }]} />;
  }

  if (!items || items.length === 0) {
    if (emptyIsBlank) return <View style={[styles.container, { backgroundColor }]} />;
    return (
      <View style={[styles.emptyContainer, { backgroundColor }]}>
        <Icon name="movie-outline" size={56} color="#ffffff" style={styles.emptyIcon} />
        <Text style={styles.emptyTitle}>{t('components.mediaPlayer.title')}</Text>
        <Text style={styles.emptyText}>
          {t('components.mediaPlayer.noItemsConfigured')}
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <WebView
        ref={webViewRef}
        source={{ html: htmlContent }}
        style={styles.webview}
        javaScriptEnabled={true}
        mediaPlaybackRequiresUserAction={false}
        allowsInlineMediaPlayback={true}
        allowsFullscreenVideo={false}
        bounces={false}
        scrollEnabled={false}
        onMessage={handleMessage}
        originWhitelist={['*']}
        mixedContentMode="compatibility"
        allowFileAccess={true}
        allowFileAccessFromFileURLs={true}
        allowUniversalAccessFromFileURLs={true}
        domStorageEnabled={true}
      />
    </View>
  );
};

function generateEmptyHTML(bgColor: string): string {
  return `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"><style>*{margin:0;padding:0}body{background:${bgColor};display:flex;align-items:center;justify-content:center;height:100vh;color:#fff;font-family:sans-serif;text-align:center}h1{font-size:48px;margin-bottom:16px}p{font-size:18px;opacity:0.7}</style></head><body><div><h1>🎬</h1><p>No media configured</p></div></body></html>`;
}

export function generatePlayerHTML(settings: {
  items: MediaItem[];
  autoPlay: boolean;
  loop: boolean;
  shuffle: boolean;
  imageDuration: number;
  showControls: boolean;
  fitMode: MediaFitMode;
  backgroundColor: string;
  blurFill?: boolean;
  transitionEnabled: boolean;
  transitionDuration: number;
  muteVideo: boolean;
  unattended: boolean;
}): string {
  const {
    items,
    autoPlay,
    loop,
    shuffle,
    imageDuration,
    showControls,
    fitMode,
    backgroundColor,
    blurFill = false,
    transitionEnabled,
    transitionDuration,
    muteVideo,
    unattended,
  } = settings;
  // Only Contain leaves bars around an image; Cover and Fill use the whole screen
  const blurFillOn = blurFill && fitMode === 'contain';

  // This goes inside a <script>: a title or an address holding "</script>" would end it and let its
  // author run code in the player, so "<" and the two line separators JavaScript reads as newlines
  // are written as unicode escapes (still the same string once parsed)
  const itemsJSON = JSON.stringify(items.map(i => ({
    url: i.url,
    type: i.type,
    duration: i.duration || imageDuration,
    // A YouTube video has no duration of its own to show: this is only a cap, set when the cloud gave one
    capSeconds: i.type === 'youtube' && i.duration ? i.duration : 0,
    videoId: i.videoId || '',
    title: i.title || '',
  }))).replace(
    new RegExp('[<' + String.fromCharCode(0x2028, 0x2029) + ']', 'g'),
    c => String.fromCharCode(92) + 'u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  );

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body { 
    width: 100%; height: 100%; overflow: hidden; 
    background: ${backgroundColor}; 
    -webkit-user-select: none; user-select: none;
    -webkit-touch-callout: none;
  }
  
  .player-container {
    width: 100%; height: 100%; position: relative;
  }
  
  /* Crossfade: the incoming slot, painted with the background colour, fades in on top of the
     outgoing one, which stays fully visible underneath until the fade is over. Fading both at
     once let the background show through halfway, a dip in brightness at every change. */
  .media-slot {
    position: absolute; top: 0; left: 0; width: 100%; height: 100%;
    display: flex; justify-content: center; align-items: center;
    background: ${backgroundColor};
    opacity: 0;
    z-index: 0;
    pointer-events: none;
    ${transitionEnabled ? `transition: opacity ${transitionDuration}ms ease-in-out;` : ''}
  }
  .media-slot.active {
    opacity: 1;
    z-index: 2;
    pointer-events: auto;
  }
  .media-slot.leaving {
    opacity: 1;
    z-index: 1;
  }
  
  .media-slot video,
  .media-slot img {
    width: 100%; height: 100%;
    object-fit: ${fitMode};
    display: block;
  }${blurFillOn ? `
  /* Blurred copy of the image behind it, filling the bars (see addBlurFill) */
  .media-slot canvas.blur-fill {
    position: absolute; top: 0; left: 0; width: 100%; height: 100%;
    object-fit: cover;
  }
  .media-slot img { position: relative; }` : ''}
  /* A page or a YouTube video: not interactive, so a tap reaches the player (secret gesture) */
  .media-slot iframe {
    width: 100%; height: 100%;
    border: 0;
    display: block;
    background: #000;
    pointer-events: none;
  }
  
  /* Controls overlay */
  .controls-bar {
    position: absolute; bottom: 0; left: 0; right: 0;
    background: linear-gradient(transparent, rgba(0,0,0,0.8));
    padding: 16px 20px;
    display: ${showControls ? 'flex' : 'none'};
    align-items: center; justify-content: center; gap: 16px;
    z-index: 100;
    opacity: 0;
    transition: opacity 0.3s ease;
  }
  .controls-bar.visible { opacity: 1; }
  
  .ctrl-btn {
    background: rgba(255,255,255,0.15);
    border: 2px solid rgba(255,255,255,0.3);
    color: white;
    width: 48px; height: 48px; border-radius: 50%;
    font-size: 18px; cursor: pointer;
    display: flex; align-items: center; justify-content: center;
    backdrop-filter: blur(4px);
    -webkit-backdrop-filter: blur(4px);
    transition: background 0.2s, transform 0.1s;
  }
  .ctrl-btn:active { 
    background: rgba(255,255,255,0.3); 
    transform: scale(0.92); 
  }
  .ctrl-btn.play-btn {
    width: 56px; height: 56px; font-size: 22px;
    border-color: rgba(255,255,255,0.5);
  }
  
  .progress-container {
    flex: 1; max-width: 200px;
    display: flex; flex-direction: column; align-items: center; gap: 4px;
  }
  .progress-track {
    width: 100%; height: 3px;
    background: rgba(255,255,255,0.2);
    border-radius: 2px; overflow: hidden;
  }
  .progress-fill {
    height: 100%; background: #fff;
    border-radius: 2px; width: 0%;
    transition: width 0.5s linear;
  }
  .progress-label {
    color: rgba(255,255,255,0.8);
    font-size: 12px; font-family: monospace;
    letter-spacing: 0.5px;
  }
  
  /* Loading spinner */
  .loading-overlay {
    position: absolute; top: 0; left: 0; width: 100%; height: 100%;
    display: none; align-items: center; justify-content: center;
    background: rgba(0,0,0,0.3); z-index: 50;
  }
  .loading-overlay.show { display: flex; }
  .spinner {
    width: 40px; height: 40px;
    border: 3px solid rgba(255,255,255,0.3);
    border-top-color: #fff;
    border-radius: 50%;
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  
  /* Error display */
  .error-overlay {
    position: absolute; top: 0; left: 0; width: 100%; height: 100%;
    display: none; align-items: center; justify-content: center;
    flex-direction: column; color: white; text-align: center;
    background: rgba(0,0,0,0.5); z-index: 40;
    font-family: sans-serif;
  }
  .error-overlay.show { display: flex; }
  .error-icon { font-size: 48px; margin-bottom: 12px; }
  .error-msg { font-size: 14px; opacity: 0.7; max-width: 80%; }
</style>
</head>
<body>
  <div class="player-container" id="playerContainer">
    <div class="media-slot" id="slotA"></div>
    <div class="media-slot" id="slotB"></div>
    <div class="loading-overlay" id="loadingOverlay"><div class="spinner"></div></div>
    <div class="error-overlay" id="errorOverlay">
      <div class="error-icon">⚠️</div>
      <div class="error-msg" id="errorMsg">Failed to load media</div>
    </div>
    <div class="controls-bar" id="controlsBar">
      <button class="ctrl-btn" id="prevBtn" onclick="player.prev()">⏮</button>
      <button class="ctrl-btn play-btn" id="playBtn" onclick="player.togglePlay()">⏸</button>
      <button class="ctrl-btn" id="nextBtn" onclick="player.next()">⏭</button>
      <div class="progress-container">
        <div class="progress-track"><div class="progress-fill" id="progressFill"></div></div>
        <span class="progress-label" id="counterLabel">1 / 1</span>
      </div>
    </div>
  </div>
  
<script>
(function() {
  'use strict';
  
  var playlist = ${itemsJSON};
  var SETTINGS = {
    autoPlay: ${autoPlay},
    loop: ${loop},
    shuffle: ${shuffle},
    imageDuration: ${imageDuration},
    showControls: ${showControls},
    transitionEnabled: ${transitionEnabled},
    transitionDuration: ${transitionDuration},
    muteVideo: ${muteVideo},
    unattended: ${unattended},
    blurFill: ${blurFillOn}
  };
  
  // DOM refs
  var slotA = document.getElementById('slotA');
  var slotB = document.getElementById('slotB');
  var loadingEl = document.getElementById('loadingOverlay');
  var errorEl = document.getElementById('errorOverlay');
  var errorMsg = document.getElementById('errorMsg');
  var controlsBar = document.getElementById('controlsBar');
  var playBtn = document.getElementById('playBtn');
  var counterLabel = document.getElementById('counterLabel');
  var progressFill = document.getElementById('progressFill');
  
  // State
  var currentIndex = 0;
  var isPlaying = SETTINGS.autoPlay;
  var activeSlot = 'A';
  var imageTimer = null;
  var progressTimer = null;
  var progressStart = 0;
  var progressDuration = 0;
  var controlsTimer = null;
  var controlsVisible = false;
  var shuffleOrder = [];
  var errorRetryTimer = null;
  var guardTimer = null;
  var GUARD_LIMIT_MS = 30000;
  // The current item stays on screen while the next one loads: the spinner only shows for an
  // item that takes longer than this (the first item shows it at once, the screen is empty then)
  var SLOW_LOAD_MS = 1000;
  var loadingTimer = null;
  var cleanupTimer = null;
  // Bumped by every move in the playlist, so a load that finishes late does not show its item
  var loadSeq = 0;
  // The next image, downloaded while the current item is on screen: { url, img }
  var preloaded = null;
  // The order of the next round of a shuffled playlist, drawn early so the next image can be preloaded
  var nextShuffleOrder = null;
  
  // Unattended: an item that never loads, or whose video freezes, would hold the screen for
  // good (no error event fires for either), so it is skipped after 30 seconds.
  function guard(el) {
    if (!SETTINGS.unattended) return;
    if (guardTimer) clearInterval(guardTimer);
    var isVideo = el.tagName === 'VIDEO';
    var since = Date.now();
    var lastTime = -1;
    guardTimer = setInterval(function() {
      var now = Date.now();
      var ready = isVideo ? el.readyState >= 2 : (el.complete && el.naturalWidth > 0);
      if (!ready) {
        if (now - since > GUARD_LIMIT_MS) { clearInterval(guardTimer); guardTimer = null; advanceToNext(); }
        return;
      }
      // An image is timer driven once it is shown; only a video can freeze
      if (!isVideo) { clearInterval(guardTimer); guardTimer = null; return; }
      if (!isPlaying || el.ended || el.currentTime !== lastTime) {
        lastTime = el.currentTime;
        since = now;
        return;
      }
      if (now - since > GUARD_LIMIT_MS) { clearInterval(guardTimer); guardTimer = null; advanceToNext(); }
    }, 2000);
  }
  
  function makeShuffleOrder() {
    var order = [];
    for (var i = 0; i < playlist.length; i++) order.push(i);
    for (var j = order.length - 1; j > 0; j--) {
      var k = Math.floor(Math.random() * (j + 1));
      var tmp = order[j];
      order[j] = order[k];
      order[k] = tmp;
    }
    return order;
  }

  function getPlaylistIndex(idx) {
    if (SETTINGS.shuffle && shuffleOrder.length > 0) {
      return shuffleOrder[idx % shuffleOrder.length];
    }
    return idx % playlist.length;
  }

  // The playlist index of the item after the current one, or -1 at the end of a playlist that
  // does not loop. Moving on uses the same answer (advanceToNext takes nextShuffleOrder).
  function upcomingIndex() {
    var nextIdx = currentIndex + 1;
    if (nextIdx < playlist.length) return getPlaylistIndex(nextIdx);
    if (!SETTINGS.loop) return -1;
    if (SETTINGS.shuffle) {
      if (!nextShuffleOrder) nextShuffleOrder = makeShuffleOrder();
      return nextShuffleOrder[0];
    }
    return 0;
  }

  function showLoading(delayMs) {
    if (loadingTimer) { clearTimeout(loadingTimer); loadingTimer = null; }
    if (!delayMs) { loadingEl.className = 'loading-overlay show'; return; }
    loadingTimer = setTimeout(function() {
      loadingTimer = null;
      loadingEl.className = 'loading-overlay show';
    }, delayMs);
  }
  function hideLoading() {
    if (loadingTimer) { clearTimeout(loadingTimer); loadingTimer = null; }
    loadingEl.className = 'loading-overlay';
  }

  // Downloads the next item while the current one is on screen when it is an image, so that moving
  // to it needs no spinner. Only the file is fetched here; it is decoded once it is put in its slot,
  // before the fade (whenDecoded), so a small tablet never holds more than the current picture and
  // the next one decoded. Nothing when the current item stays for good (a live stream with no end),
  // nor when the next item is the same address (a single image or stream: no second connection).
  function preloadNext() {
    var current = playlist[getPlaylistIndex(currentIndex)];
    var idx = upcomingIndex();
    var item = idx >= 0 ? playlist[idx] : null;
    var endless = current && current.type !== 'video' && current.type !== 'web' && current.type !== 'youtube' && !(imageSeconds(current) > 0);
    if (!item || item.type !== 'image' || endless || (current && item.url === current.url)) {
      dropPreloaded();
      return;
    }
    if (preloaded && preloaded.url === item.url) return;
    dropPreloaded();
    var img = new Image();
    img.draggable = false;
    img.src = item.url;
    preloaded = { url: item.url, img: img };
  }

  function dropPreloaded() {
    if (!preloaded) return;
    // Stops a download still running
    preloaded.img.removeAttribute('src');
    preloaded = null;
  }

  // The image preloaded for this address, unless it failed (then a fresh try, as before preloading)
  function imageFor(url) {
    var p = preloaded;
    preloaded = null;
    if (p && p.url === url && !(p.img.complete && !p.img.naturalWidth)) return p.img;
    if (p) p.img.removeAttribute('src');
    var img = new Image();
    img.draggable = false;
    img.src = url;
    return img;
  }

  // Calls back once the image is decoded, so the fade does not start on an image still being drawn
  function whenDecoded(img, cb) {
    var done = false;
    function go() { if (!done) { done = true; cb(); } }
    if (typeof img.decode === 'function') img.decode().then(go, go); else go();
  }
  // Unattended: nobody reads an error on a wall screen, and it carries the URL (and any token in it)
  function showError(msg) {
    if (SETTINGS.unattended) return;
    errorMsg.textContent = msg;
    errorEl.className = 'error-overlay show';
  }
  function hideError() { errorEl.className = 'error-overlay'; }
  
  function updateControls() {
    if (!SETTINGS.showControls) return;
    var realIdx = getPlaylistIndex(currentIndex);
    counterLabel.textContent = (realIdx + 1) + ' / ' + playlist.length;
    playBtn.textContent = isPlaying ? '⏸' : '▶';
  }
  
  function showControlsBar() {
    if (!SETTINGS.showControls) return;
    controlsBar.className = 'controls-bar visible';
    controlsVisible = true;
    clearTimeout(controlsTimer);
    controlsTimer = setTimeout(function() {
      if (isPlaying) {
        controlsBar.className = 'controls-bar';
        controlsVisible = false;
      }
    }, 3000);
  }
  
  // How long an image stays: its own duration, else the default of the settings. A default of 0
  // means "no end": the image (or a live MJPEG stream) stays until someone moves the playlist.
  // Anything that is not a number of seconds falls back to 10 rather than to a zero-length slide.
  function imageSeconds(item) {
    var d = (item && item.duration) || SETTINGS.imageDuration;
    return d >= 0 ? d : 10;
  }

  // Shows the progress bar and arms the timer that moves to the next item. Nothing for "no end".
  function holdImage(seconds) {
    if (!(seconds > 0)) return;
    if (SETTINGS.showControls) startProgress(seconds);
    imageTimer = setTimeout(function() { advanceToNext(); }, seconds * 1000);
  }

  function startProgress(durationSec) {
    progressFill.style.transition = 'none';
    progressFill.style.width = '0%';
    progressStart = Date.now();
    progressDuration = durationSec * 1000;
    
    // Force reflow then animate
    void progressFill.offsetWidth;
    progressFill.style.transition = 'width ' + durationSec + 's linear';
    progressFill.style.width = '100%';
  }
  
  function stopProgress() {
    progressFill.style.transition = 'none';
    progressFill.style.width = '0%';
  }
  
  function clearTimers() {
    if (imageTimer) { clearTimeout(imageTimer); imageTimer = null; }
    if (errorRetryTimer) { clearTimeout(errorRetryTimer); errorRetryTimer = null; }
    if (guardTimer) { clearInterval(guardTimer); guardTimer = null; }
    if (frameTimer) { clearTimeout(frameTimer); frameTimer = null; }
    if (frameMessageHandler) { window.removeEventListener('message', frameMessageHandler); frameMessageHandler = null; }
    stopProgress();
  }
  
  // Fills the bars around an image that does not match the screen with a blurred, zoomed copy of
  // it. The copy is drawn once, small (64 pixels wide) and blurred, into a canvas the page then
  // stretches over the slot: the blur costs one small drawing per image, and showing or fading it
  // afterwards costs no more than a plain image. A CSS blur over a full-screen layer would be
  // computed again at every frame of a crossfade, too much for a low-end tablet.
  // Images only: a video would need a new copy at every frame.
  function addBlurFill(slot, img) {
    if (!SETTINGS.blurFill) return;
    var w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h) return;
    var sw = slot.clientWidth || window.innerWidth;
    var sh = slot.clientHeight || window.innerHeight;
    // Same shape as the screen (within 1 %): no bars to fill
    if (sw && sh && Math.abs(w / h - sw / sh) <= 0.01 * (sw / sh)) return;
    try {
      var canvas = document.createElement('canvas');
      var ctx = canvas.getContext('2d');
      if (!ctx) return;
      // Without canvas filters (WebView older than Chrome 52), an even smaller copy, softened by
      // the stretching alone
      var canBlur = typeof ctx.filter === 'string';
      var cw = canBlur ? 64 : 16;
      var ch = Math.max(1, Math.round(cw * h / w));
      canvas.width = cw;
      canvas.height = ch;
      // Drawn a little larger than the canvas: a blur fades to transparent at the edges otherwise
      var m = canBlur ? 6 : 0;
      if (canBlur) ctx.filter = 'blur(3px)';
      ctx.drawImage(img, -m, -m, cw + 2 * m, ch + 2 * m);
      if (canBlur) ctx.filter = 'none';
      // A little darker, so the photo stands out from its own copy
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.fillRect(0, 0, cw, ch);
      canvas.className = 'blur-fill';
      slot.insertBefore(canvas, slot.firstChild);
    } catch (e) {
      // No fill, the background colour stays
    }
  }

  function getActiveSlot() { return activeSlot === 'A' ? slotA : slotB; }
  function getInactiveSlot() { return activeSlot === 'A' ? slotB : slotA; }
  
  function swapSlots() {
    var active = getActiveSlot();
    var inactive = getInactiveSlot();
    inactive.classList.remove('leaving');
    inactive.classList.add('active');
    active.classList.remove('active');
    active.classList.add('leaving');
    activeSlot = activeSlot === 'A' ? 'B' : 'A';

    // Clean the old slot after the transition, then get the next image ready
    if (cleanupTimer) clearTimeout(cleanupTimer);
    cleanupTimer = setTimeout(function() {
      cleanupTimer = null;
      active.classList.remove('leaving');
      active.innerHTML = '';
      preloadNext();
    }, SETTINGS.transitionEnabled ? SETTINGS.transitionDuration + 100 : 50);
  }

  // The first item goes straight into slot A, with nothing to fade from
  function showFirst() {
    slotA.classList.add('active');
    preloadNext();
  }
  

  // A web page and a YouTube video are shown live: they need the network and have no offline copy.
  // Without it the item is skipped, after a pause so that a playlist made only of them does not spin.
  var frameTimer = null;
  var frameMessageHandler = null;
  function isOffline() { return typeof navigator !== 'undefined' && navigator.onLine === false; }
  function skipLater(ms) {
    if (errorRetryTimer) clearTimeout(errorRetryTimer);
    errorRetryTimer = setTimeout(function() { hideError(); advanceToNext(); }, ms || 3000);
  }

  // A frame that neither loads nor reports must not hold the screen
  function watchFrame(isShown, label) {
    if (frameTimer) clearTimeout(frameTimer);
    frameTimer = setTimeout(function() {
      frameTimer = null;
      if (isShown()) return;
      hideLoading();
      showError('Failed to load ' + label);
      skipLater(SETTINGS.unattended ? 0 : 3000);
    }, GUARD_LIMIT_MS);
  }

  function makeFrame(src) {
    var frame = document.createElement('iframe');
    frame.setAttribute('scrolling', 'no');
    frame.setAttribute('allowfullscreen', '');
    frame.src = src;
    return frame;
  }

  function loadWeb(slot, item, first) {
    if (isOffline()) { hideLoading(); skipLater(3000); return; }
    showLoading();
    var dur = item.duration || 30;
    var shown = false;
    var frame = makeFrame(item.url);
    // Scripts and forms for the page to work, no top navigation and no popups: the page cannot
    // take the player over
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
    frame.addEventListener('load', function() {
      if (shown) return;
      shown = true;
      hideLoading();
      if (first) showFirst(); else swapSlots();
      if (isPlaying) {
        if (SETTINGS.showControls) startProgress(dur);
        imageTimer = setTimeout(function() { advanceToNext(); }, dur * 1000);
      }
    });
    slot.appendChild(frame);
    watchFrame(function() { return shown; }, 'web page');
  }

  function loadYoutube(slot, item, first) {
    if (isOffline()) { hideLoading(); skipLater(3000); return; }
    showLoading();
    var shown = false;
    var finished = false;
    // The cloud's page plays the video (YouTube refuses a page without an origin, like this one) and
    // tells us what the player says: its own address is where the messages must come from
    var src = item.url + (item.url.indexOf('?') >= 0 ? '&' : '?') + 'mute=' + (SETTINGS.muteVideo ? '1' : '0');
    var playerOrigin = '';
    try { playerOrigin = new URL(item.url).origin; } catch (e) { playerOrigin = ''; }
    var frame = makeFrame(src);
    frame.setAttribute('allow', 'autoplay; encrypted-media');
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    function finish() {
      if (finished) return;
      finished = true;
      if (isPlaying) advanceToNext();
    }
    frameMessageHandler = function(ev) {
      if (ev.source !== frame.contentWindow || !playerOrigin || ev.origin !== playerOrigin) return;
      var data = ev.data;
      if (typeof data === 'string') { try { data = JSON.parse(data); } catch (e) { return; } }
      if (!data || typeof data !== 'object') return;
      var state = null;
      if (data.event === 'onStateChange') state = data.info;
      else if (data.event === 'infoDelivery' && data.info && typeof data.info.playerState === 'number') state = data.info.playerState;
      if (data.event === 'onError') {
        // A video that cannot be embedded (owner's choice, removed, private)
        hideLoading();
        showError('This YouTube video cannot be played');
        skipLater(SETTINGS.unattended ? 0 : 3000);
        return;
      }
      if (state === 1 && !shown) {
        shown = true;
        hideLoading();
        if (first) showFirst(); else swapSlots();
        // An optional cap; otherwise the video ends the item
        if (isPlaying && item.capSeconds) imageTimer = setTimeout(finish, item.capSeconds * 1000);
      }
      if (state === 0 && shown) finish();
    };
    window.addEventListener('message', frameMessageHandler);
    slot.appendChild(frame);
    watchFrame(function() { return shown; }, 'YouTube video');
  }

  function loadMedia(index) {
    if (playlist.length === 0) return;
    
    var realIdx = getPlaylistIndex(index);
    var item = playlist[realIdx];
    if (!item) return;
    
    clearTimers();
    hideError();
    loadSeq++;

    // A move during a fade: the slot about to be filled is the one still fading out
    if (cleanupTimer) { clearTimeout(cleanupTimer); cleanupTimer = null; }
    var slot = getInactiveSlot();
    slot.classList.remove('leaving');
    slot.innerHTML = '';

    if (item.type === 'video') {
      loadVideo(slot, item, realIdx);
    } else if (item.type === 'web') {
      loadWeb(slot, item, false);
    } else if (item.type === 'youtube') {
      loadYoutube(slot, item, false);
    } else {
      loadImage(slot, item, false);
    }
    
    updateControls();
  }
  
  function loadVideo(slot, item, realIdx) {
    showLoading(SLOW_LOAD_MS);
    var video = document.createElement('video');
    video.src = item.url;
    video.autoplay = isPlaying;
    video.muted = SETTINGS.muteVideo;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.preload = 'auto';
    
    video.addEventListener('loadeddata', function() {
      hideLoading();
      swapSlots();
      if (isPlaying && SETTINGS.showControls) {
        startProgress(video.duration || 0);
      }
    });
    
    video.addEventListener('ended', function() {
      stopProgress();
      if (isPlaying) {
        advanceToNext();
      }
    });
    
    video.addEventListener('error', function(e) {
      hideLoading();
      showError('Failed to load video: ' + item.url);
      errorRetryTimer = setTimeout(function() {
        hideError();
        advanceToNext();
      }, 3000);
    });
    
    video.addEventListener('timeupdate', function() {
      if (SETTINGS.showControls && video.duration) {
        var pct = (video.currentTime / video.duration) * 100;
        progressFill.style.transition = 'none';
        progressFill.style.width = pct + '%';
      }
    });
    
    slot.appendChild(video);
    guard(video);
  }
  
  function loadImage(slot, item, first) {
    var seq = loadSeq;
    var img = imageFor(item.url);
    var dur = imageSeconds(item);
    var loaded = false;

    function onLoad() {
      if (loaded) return;
      loaded = true;
      whenDecoded(img, function() {
        if (seq !== loadSeq) return;
        addBlurFill(slot, img);
        hideLoading();
        if (first) showFirst(); else swapSlots();
        if (isPlaying) holdImage(dur);
      });
    }

    img.addEventListener('load', onLoad);
    
    img.addEventListener('error', function() {
      if (seq !== loadSeq) return;
      hideLoading();
      showError('Failed to load image: ' + item.url);
      errorRetryTimer = setTimeout(function() {
        hideError();
        advanceToNext();
      }, 3000);
    });

    slot.appendChild(img);
    // A preloaded image is ready already (its load event is gone): no spinner, straight to the fade
    if (img.complete && img.naturalWidth > 0) onLoad();
    else showLoading(first ? 0 : SLOW_LOAD_MS);
    guard(img);
  }
  
  function advanceToNext() {
    var nextIdx = currentIndex + 1;
    if (nextIdx >= playlist.length) {
      if (SETTINGS.loop) {
        // The order the next image was preloaded for, when there is one
        if (SETTINGS.shuffle) shuffleOrder = nextShuffleOrder || makeShuffleOrder();
        nextShuffleOrder = null;
        nextIdx = 0;
      } else {
        isPlaying = false;
        updateControls();
        return;
      }
    }
    currentIndex = nextIdx;
    loadMedia(currentIndex);
  }
  
  function advanceToPrev() {
    var prevIdx = currentIndex - 1;
    if (prevIdx < 0) {
      if (SETTINGS.loop) {
        prevIdx = playlist.length - 1;
      } else {
        return;
      }
    }
    currentIndex = prevIdx;
    loadMedia(currentIndex);
  }
  
  // Public API
  window.player = {
    togglePlay: function() {
      isPlaying = !isPlaying;
      var slot = getActiveSlot();
      var video = slot.querySelector('video');
      if (video) {
        if (isPlaying) {
          video.play().catch(function(){});
        } else {
          video.pause();
        }
      } else if (isPlaying) {
        // Image: restart timer
        var realIdx = getPlaylistIndex(currentIndex);
        var item = playlist[realIdx];
        holdImage(imageSeconds(item));
      } else {
        clearTimers();
      }
      updateControls();
      showControlsBar();
    },
    next: function() {
      advanceToNext();
      showControlsBar();
    },
    prev: function() {
      advanceToPrev();
      showControlsBar();
    }
  };
  
  // Touch/click interactions
  document.addEventListener('click', function(e) {
    // Report interaction to React Native
    if (window.ReactNativeWebView) {
      window.ReactNativeWebView.postMessage(JSON.stringify({
        type: 'interaction',
        isTap: true,
        x: e.clientX,
        y: e.clientY
      }));
    }
    
    // Toggle controls visibility
    if (SETTINGS.showControls) {
      if (controlsVisible) {
        controlsBar.className = 'controls-bar';
        controlsVisible = false;
      } else {
        showControlsBar();
      }
    }
  });
  
  // Initialize
  if (SETTINGS.shuffle) shuffleOrder = makeShuffleOrder();
  
  // Load first item directly into slot A
  if (playlist.length > 0) {
    var firstRealIdx = getPlaylistIndex(0);
    var firstItem = playlist[firstRealIdx];
    
    if (firstItem.type === 'web') {
      loadWeb(slotA, firstItem, true);
    } else if (firstItem.type === 'youtube') {
      loadYoutube(slotA, firstItem, true);
    } else if (firstItem.type === 'video') {
      var video = document.createElement('video');
      video.src = firstItem.url;
      video.autoplay = isPlaying;
      video.muted = SETTINGS.muteVideo;
      video.playsInline = true;
      video.setAttribute('playsinline', '');
      video.setAttribute('webkit-playsinline', '');
      video.preload = 'auto';
      
      video.addEventListener('loadeddata', function() {
        hideLoading();
        showFirst();
        if (isPlaying && SETTINGS.showControls) {
          startProgress(video.duration || 0);
        }
      });
      video.addEventListener('ended', function() {
        stopProgress();
        if (isPlaying) advanceToNext();
      });
      video.addEventListener('error', function() {
        hideLoading();
        showError('Failed to load video: ' + firstItem.url);
        errorRetryTimer = setTimeout(function() { hideError(); advanceToNext(); }, 3000);
      });
      video.addEventListener('timeupdate', function() {
        if (SETTINGS.showControls && video.duration) {
          var pct = (video.currentTime / video.duration) * 100;
          progressFill.style.transition = 'none';
          progressFill.style.width = pct + '%';
        }
      });
      
      showLoading();
      slotA.appendChild(video);
      guard(video);
    } else {
      loadImage(slotA, firstItem, true);
    }
    
    updateControls();
  }
})();
</script>
</body>
</html>`;
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  webview: {
    flex: 1,
    backgroundColor: 'transparent',
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 40,
  },
  emptyIcon: {
    fontSize: 64,
    marginBottom: 16,
  },
  emptyTitle: {
    fontSize: 24,
    fontWeight: 'bold',
    color: '#ffffff',
    marginBottom: 12,
  },
  emptyText: {
    fontSize: 16,
    color: 'rgba(255,255,255,0.7)',
    textAlign: 'center',
    lineHeight: 24,
  },
});

export default MediaPlayerComponent;
