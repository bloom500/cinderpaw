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
