import { searchPhoto, signature, rank } from './match.js';

// Use the page's existing allCaps, state and renderGallery so navigation follows the matches.
const byId = id => document.getElementById(id);
const main = document.querySelector('main');
const preview = byId('preview');
const ctx = preview.getContext('2d');
const diameter = byId('diameter');
const status = byId('lensStatus');
const hint = byId('lensHint');
const intro = hint.textContent;
let index, photo, circle;
let request = 0;

// Only fetch the small index when needed. New CSV entries work immediately.
export async function loadIndex() {
  const saved = await fetch('src/data/lens.json').then(res => res.json());
  const entries = {};
  const canvas = document.createElement('canvas');
  for (const { image } of allCaps) {
    if (saved[image]) {
      entries[image] = saved[image];
      continue;
    }
    const img = new Image();
    for (const ext of ['png', 'jpg']) {
      img.src = `public/images/${imageName(image)}.${ext}`;
      try { await img.decode(); } catch { continue; }
      const pixels = resize(img, canvas, 256);
      entries[image] = signature(pixels);
      break;
    }
  }
  if (!Object.keys(entries).length) throw new Error('Empty image index');
  return entries;
}

function resize(img, canvas, size) {
  const scale = size / Math.max(img.width, img.height);
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  const context = canvas.getContext('2d');
  context.drawImage(img, 0, 0, canvas.width, canvas.height);
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

function showMatches(results = rank(photo, circle, index)) {
  state.matches = results.slice(0, 5).map(result => allCaps.find(c => c.image === result.image));
  const [first, second] = results;
  // A shared logo can have several colour variants.
  const clear = first.match > 0 && first.score >= .43 && first.penalty < .26
    && (!second || first.score - second.score >= .18);
  main.classList.toggle('has-match', clear);
  if (clear) {
    status.textContent = 'Meilleure correspondance · ' + state.matches[0].name;
  } else if (Math.abs(first.match) >= .6) {
    const count = second && Math.abs(second.match) >= .6 ? 2 : 1;
    status.textContent = 'Motif proche · ' + state.matches.slice(0, count).map(c => c.name).join(' ou ');
  } else {
    status.textContent = 'Aucune correspondance fiable. Voici les capsules les plus proches.';
  }
  renderGallery();
}

function drawCrop() {
  const { width, height } = photo;
  const { r } = circle;
  circle.x = Math.max(r, Math.min(width - r, circle.x));
  circle.y = Math.max(r, Math.min(height - r, circle.y));
  ctx.putImageData(photo, 0, 0);
  const mask = new Path2D();
  mask.arc(circle.x, circle.y, r, 0, 2 * Math.PI);
  const shade = new Path2D(mask);
  shade.rect(0, 0, width, height);
  ctx.fillStyle = '#0009';
  ctx.fill(shade, 'evenodd');
  ctx.strokeStyle = '#ffcf60';
  ctx.lineWidth = 3;
  ctx.stroke(mask);
}

async function selectPhoto(event) {
  const file = event.target.files[0];
  if (!file) return;
  event.target.value = '';
  const id = ++request;
  status.textContent = 'Recherche en cours…';
  try {
    index ??= await loadIndex();
    const img = await createImageBitmap(file);
    if (id !== request) return img.close();
    photo = resize(img, preview, 384);
    img.close();
    const search = searchPhoto(photo, index);
    circle = search.circle;
    diameter.max = Math.min(photo.width, photo.height);
    diameter.min = Math.min(20, diameter.max);
    diameter.value = 2 * circle.r;
    byId('crop').hidden = false;
    hint.textContent = 'Déplacez le cercle sur la capsule et ajustez son diamètre avec le curseur.';
    drawCrop();
    showMatches(search.results);
  } catch {
    if (id !== request) return;
    status.textContent = index
      ? 'Impossible de lire la photo. Essayez un fichier JPG ou PNG.'
      : 'Impossible de charger l’index. Vérifiez votre connexion et le fichier src/data/lens.json.';
  }
}

// Adjust the selection while dragging, compare once on release.
function moveCircle(event) {
  const box = preview.getBoundingClientRect();
  circle.x = (event.clientX - box.left) * photo.width / box.width;
  circle.y = (event.clientY - box.top) * photo.height / box.height;
  drawCrop();
}
preview.onpointerdown = event => {
  preview.setPointerCapture(event.pointerId);
  moveCircle(event);
};
preview.onpointermove = event => {
  if (preview.hasPointerCapture(event.pointerId)) moveCircle(event);
};
preview.onpointerup = () => showMatches();
preview.onkeydown = event => {
  const delta = { ArrowLeft: [-2, 0], ArrowRight: [2, 0], ArrowUp: [0, -2], ArrowDown: [0, 2] }[event.key];
  if (!delta) return;
  event.preventDefault();
  circle.x += delta[0];
  circle.y += delta[1];
  drawCrop();
  showMatches();
};
diameter.oninput = () => { circle.r = diameter.value / 2; drawCrop(); };
diameter.onchange = () => showMatches();

function toggleLens() {
  const open = main.classList.toggle('photo-mode');
  request++; // Ignore a photo that finishes decoding after closing.
  byId('lensBtn').setAttribute('aria-expanded', open);
  byId(open ? 'pickPhoto' : 'lensBtn').focus();
  window.scrollTo(0, 0);
  if (open) {
    state.matches = [...allCaps].sort((a, b) => a.name.localeCompare(b.name));
  } else {
    photo = null;
    preview.width = 0;
    byId('crop').hidden = true;
    main.classList.remove('has-match');
    hint.textContent = intro;
    status.textContent = '';
    state.matches = null;
  }
  renderGallery();
}

byId('lensBtn').onclick = byId('lensClose').onclick = toggleLens;
byId('pickPhoto').onclick = () => byId('photoFile').click();
byId('takePhoto').onclick = () => byId('camera').click();
byId('photoFile').onchange = byId('camera').onchange = selectPhoto;
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && main.classList.contains('photo-mode') && !currentModalId && !statsDialog.open) {
    toggleLens();
  }
}, true);
