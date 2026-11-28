/* Cinderpaw startup skeleton (22 Nov).
 *
 * Runs right after `#cinderpaw-startup` is parsed (a plain script tag below it in
 * index.html), so the bars are there in the first paint. It draws the snapshot that
 * cinderpaw-prepaint.js found and checked (window.__cinderpawSkeleton; written by
 * src/lib/startupSkeleton.ts): three layers, each on its own opaque ground, that
 * cinderpaw-prepaint.js later sends away one after another (sidebar, page, composer)
 * so the real screen takes their place. Nothing to draw: it does nothing, and the
 * sleeping Cubby scene stays as it always was.
 */
(function () {
  'use strict';
  var snap = window.__cinderpawSkeleton;
  var host = document.getElementById('cinderpaw-startup');
  if (!snap || !host) return;

  var NAV_W = 256; /* SideNav's NAV_W */
  if (!snap.bones) snap.bones = snap.fallback === 'app' ? appBones(snap.w, snap.h) : wizardBones(snap.w, snap.h);

  /* A bar for a line of text, a round bone for an icon, an outlined box (r < 0) for the composer. */
  function bar(x, y, w, h, l) { return { x: x, y: y, w: w, h: h, r: h / 2, l: l }; }

  /* The first onboarding card, from its own layout measured 24 Nov at 1280x800 and 1024x700: a
   * centred column at most 1072 px wide (40 px margins), the film on the right 0.557 of it, 16:9,
   * the text on the left 0.411 of it, all centred on the window's middle. A narrow window stacks. */
  function wizardBones(vw, vh) {
    var cw = Math.min(vw - 80, 1072), left = (vw - cw) / 2, mid = vh / 2, b = [];
    b.push({ x: left, y: 32, w: 32, h: 32, r: 16, l: 1 }, bar(left + 44, 39, 108, 18, 1));
    b.push(bar(left, vh * 0.29 - 60, 140, 10, 1)); /* "1 of 3 · Installed": top 167 at 800 high, 138 at 700 */
    var tw = vw >= 860 ? cw * 0.411 : cw;
    b.push(bar(left, mid - 136, Math.min(176, tw), 30, 1), bar(left, mid - 87, Math.min(118, tw), 30, 1));
    b.push(bar(left, mid - 31, Math.min(200, tw), 18, 1));
    b.push(bar(left, mid + 7, tw, 14, 1), bar(left, mid + 33, tw * 0.72, 14, 1));
    b.push(bar(left, mid + 70, 127, 36, 1));
    if (vw >= 860) {
      var fw = cw * 0.557, fh = fw * 9 / 16;
      b.push({ x: left + cw - fw, y: mid - 21 - fh / 2, w: fw, h: fh, r: 18, l: 1 });
    }
    b.push(bar(left, vh * 0.746, 163, 54, 1), bar(left + 179, vh * 0.746 + 14, 30, 26, 1));
    return b;
  }

  /* The empty chat, for a returning person whose window has no measured shape yet (a new size):
   * the sidebar's logo and rows, the greeting a little above the middle, the composer at the bottom. */
  function appBones(vw, vh) {
    var side = vw >= 900, b = [], i;
    if (side) {
      b.push({ x: 16, y: 14, w: 28, h: 28, r: 14, l: 0 }, bar(54, 20, 96, 16, 0));
      for (i = 0; i < 4; i++) b.push(bar(18, 70 + i * 36, 18, 18, 0), bar(46, 72 + i * 36, 110 - (i % 2) * 24, 14, 0));
      for (i = 0; i < 7; i++) b.push(bar(18, 236 + i * 34, 170 - (i * 23) % 70, 12, 0));
    }
    var px = side ? NAV_W : 0, pw = vw - px, cx = px + pw / 2;
    var gw = Math.min(360, pw - 48);
    b.push(bar(cx - gw / 2, vh / 2 - 96, gw, 34, 1), bar(cx - gw * 0.36, vh / 2 - 44, gw * 0.72, 16, 1));
    var cw = Math.min(768, pw - 48), ch = 108;
    b.push({ x: cx - cw / 2, y: vh - ch - 24, w: cw, h: ch, r: -28, l: 2 });
    b.push(bar(cx - cw / 2 + 20, vh - ch - 24 + 22, cw * 0.42, 14, 2));
    return b;
  }
  var hasSide = false, box = null, i, b;
  for (i = 0; i < snap.bones.length; i++) {
    b = snap.bones[i];
    if (b.l === 0) hasSide = true;
    if (b.r < 0) box = b;
  }

  function layer(cls, left, top, width, height) {
    var el = document.createElement('div');
    el.className = 'cp-sk-layer ' + cls;
    el.style.left = left + 'px';
    el.style.top = top + 'px';
    if (width !== null) el.style.width = width + 'px'; else el.style.right = '0';
    if (height !== null) el.style.height = height + 'px'; else el.style.bottom = '0';
    /* The bars sit in one inner sheet that breathes (opacity only, so the compositor does it
     * without repainting a bar: measured 22 Nov, a moving shine repainted every bar every frame). */
    var bones = document.createElement('div');
    bones.className = 'cp-sk-bones';
    el.appendChild(bones);
    host.appendChild(el);
    return { el: bones, x: left, y: top };
  }
  var PAD = 10;
  var layers = [
    hasSide ? layer('cp-sk-side', 0, 0, NAV_W, null) : null,
    layer('cp-sk-page', hasSide ? NAV_W : 0, 0, null, null),
    box ? layer('cp-sk-composer', box.x - PAD, box.y - PAD, box.w + PAD * 2, box.h + PAD * 2) : null,
  ];

  for (i = 0; i < snap.bones.length; i++) {
    b = snap.bones[i];
    var into = layers[b.l] || layers[1];
    var bone = document.createElement('div');
    bone.className = b.r < 0 ? 'cp-bone cp-bone-box' : 'cp-bone';
    bone.style.left = (b.x - into.x) + 'px';
    bone.style.top = (b.y - into.y) + 'px';
    bone.style.width = b.w + 'px';
    bone.style.height = b.h + 'px';
    bone.style.borderRadius = (b.r < 0 ? -b.r : b.r) + 'px';
    into.el.appendChild(bone);
  }
})();
