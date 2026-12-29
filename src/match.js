// Unwrap the cap into concentric rings. A rotation becomes a shift along each row.
const rings = 12;
const sectors = 48;
const angles = Array.from({ length: sectors }, (_, i) => 2 * Math.PI * i / sectors);
const cos = angles.map(Math.cos);
const sin = angles.map(Math.sin);

function pixel(width, height, x, y) {
  const col = Math.max(0, Math.min(width - 1, Math.round(x)));
  const row = Math.max(0, Math.min(height - 1, Math.round(y)));
  return 4 * (row * width + col);
}

// Prefer an edge that runs all around the rim, with less detail just beyond it.
function rimScore(image, x, y, radius, gap, refine) {
  const { width, height, data } = image;
  let score = 0;
  for (let i = 0; i < sectors; i++) {
    const at = r => pixel(width, height, x + cos[i] * r, y + sin[i] * r);
    const inner = at(radius - 2 * gap);
    const inside = at(radius - gap);
    const outside = at(radius + gap);
    const beyond = at(radius + 2 * gap);
    let edge = 0, rim = 0, noise = 0;
    for (let c = 0; c < 4; c++) {
      edge += Math.abs(data[inside + c] - data[outside + c]);
      rim += Math.abs(data[inner + c] - data[inside + c]);
      noise += Math.abs(data[beyond + c] - data[outside + c]);
    }
    // At close range the ridges help separate the rim from a cast shadow.
    score += Math.min(edge, 130);
    if (refine) score += .35 * Math.min(rim, 120);
    score -= .32 * Math.min(noise, 160);
  }
  return score;
}

// Scan coarsely, then refine only around the most promising circle.
export function findCircle(image, divisions = 24) {
  const { width, height } = image;
  const size = Math.min(width, height);
  let best = { x: width / 2, y: height / 2, r: size * .38 };
  let range = Math.max(width, height);
  for (let step = size / divisions; step >= .8; step /= 2) {
    const { x, y, r } = best;
    let high = 0;
    const minRadius = Math.max(.12 * size, r - range);
    const maxRadius = Math.min(size / 2, r + range);
    for (let radius = minRadius; radius <= maxRadius; radius += step) {
      const gap = Math.max(step, radius * .045);
      const margin = radius + gap;
      const right = Math.min(width - margin, x + range);
      const bottom = Math.min(height - margin, y + range);
      for (let cx = Math.max(margin, x - range); cx < right; cx += step) {
        for (let cy = Math.max(margin, y - range); cy < bottom; cy += step) {
          const score = rimScore(image, cx, cy, radius, gap, range < size) * (1 + 1.35 * radius / size);
          if (score > high) {
            best = { x: cx, y: cy, r: radius };
            high = score;
          }
        }
      }
    }
    range = 2 * step;
  }
  return best;
}

// Average a 3 × 3 neighbourhood to soften small reflections and fine print.
function sample({ width, height, data }, x, y, step) {
  const rgb = [0, 0, 0];
  for (let dy = -step; dy <= step; dy += step) {
    for (let dx = -step; dx <= step; dx += step) {
      const p = pixel(width, height, x + dx, y + dy);
      for (let c = 0; c < 3; c++) rgb[c] += data[p + c] / 9;
    }
  }
  return rgb;
}

// The collection's transparent PNGs already give us the cap outline.
function referenceCircle(image) {
  const { width, height, data } = image;
  let x = 0, y = 0, area = 0;
  for (let i = 0; i < width * height; i++) {
    if (data[4 * i + 3] < 128) continue;
    x += i % width;
    y += Math.floor(i / width);
    area++;
  }
  if (!area || area > .9 * width * height) return findCircle(image);
  return { x: x / area, y: y / area, r: Math.sqrt(area / Math.PI) };
}

const side = 64;
const mid = (side - 1) / 2;
const points = rings * sectors;

// Measure a pixel against its neighbourhood so light falling across the metal
// has less influence than the lines of the logo.
function localContrast(grey, x, y) {
  let sum = 0, squares = 0, count = 0;
  for (let j = Math.max(0, y - 5); j <= Math.min(side - 1, y + 5); j++) {
    for (let i = Math.max(0, x - 5); i <= Math.min(side - 1, x + 5); i++) {
      const value = grey[j * side + i];
      sum += value;
      squares += value * value;
      count++;
    }
  }
  const mean = sum / count;
  const variance = squares / count - mean * mean;
  return Math.tanh((grey[y * side + x] - mean) / Math.sqrt(variance + 64));
}

function features(image, { x, y, r }, enhance = false) {
  const grey = new Float32Array(side * side);
  const channels = [[], [], []];
  const greenPlane = new Float32Array(grey.length);
  const step = Math.max(1, Math.round(r / side));
  for (let i = 0; i < grey.length; i++) {
    const dx = (i % side - mid) / mid;
    const dy = (Math.floor(i / side) - mid) / mid;
    const [red, green, blue] = sample(image, x + dx * r, y + dy * r, step);
    grey[i] = .3 * red + .6 * green + .1 * blue;
    greenPlane[i] = green;
    if (dx * dx + dy * dy < .65) {
      channels[0].push(grey[i]);
      channels[1].push(128 + (red - green) / 2);
      channels[2].push(128 + (blue - green) / 2);
    }
  }
  // Keep the distribution of colours inside the rim, including small accents.
  const colour = channels.flatMap(values => {
    values.sort((a, b) => a - b);
    return [.06, .30, .70, .94].map(q => values[Math.floor(values.length * q)]);
  });
  // In deep shadow the green channel can reveal print lost in greyscale.
  const dark = colour[3] < 100; // Even the 94th percentile is dark.
  const signal = enhance && dark ? greenPlane : grey;
  const detail = signal.map((_, i) => localContrast(signal, i % side, Math.floor(i / side)));
  return { detail, colour };
}

// Bilinear interpolation for small changes in position, angle and size.
function read(map, x, y) {
  x = Math.max(0, Math.min(side - 1, x));
  y = Math.max(0, Math.min(side - 1, y));
  const col = Math.min(side - 2, Math.floor(x));
  const row = Math.min(side - 2, Math.floor(y));
  const i = row * side + col;
  const dx = x - col, dy = y - row;
  const top = (1 - dx) * map[i] + dx * map[i + 1];
  const bottom = (1 - dx) * map[i + side] + dx * map[i + side + 1];
  return (1 - dy) * top + dy * bottom;
}

// Sample the print along 48 radii. One rotation step shifts the array by 12 values.
function polar(map, { x = 0, y = 0, zoom = 1, angle = 0 } = {}) {
  const pattern = new Float32Array(points);
  const step = mid * .76 * zoom / rings;
  for (let i = 0; i < sectors; i++) {
    const dx = step * Math.cos(angle + angles[i]);
    const dy = step * Math.sin(angle + angles[i]);
    for (let j = 0; j < rings; j++) {
      pattern[i * rings + j] = read(map, mid + x + (j + .75) * dx, mid + y + (j + .75) * dy);
    }
  }
  return pattern;
}

function dot(a, b, offset = 0) {
  let sum = 0;
  for (let i = 0; i < points; i++) sum += a[i] * b[i + offset];
  return sum;
}

function normalise(pattern) {
  const length = Math.sqrt(dot(pattern, pattern)) || 1;
  for (let i = 0; i < points; i++) pattern[i] /= length;
  return pattern;
}

export function signature(image, circle = referenceCircle(image)) {
  const { detail, colour } = features(image, circle);
  const pattern = polar(detail).map(v => 128 + v * 127);
  return btoa(String.fromCharCode(...new Uint8ClampedArray([...pattern, ...colour])));
}

function unpack(text) {
  const bytes = atob(text);
  const pattern = new Float32Array(points);
  for (let i = 0; i < points; i++) pattern[i] = bytes.charCodeAt(i) - 128;
  return { pattern: normalise(pattern), colour: bytes.slice(points) };
}

function colourPenalty(a, b) {
  // Allow more variation in brightness than in the two colour channels.
  let distance = 0;
  for (let i = 0; i < a.length; i++) {
    distance += Math.abs(a[i] - b.charCodeAt(i)) * (i < 4 ? .38 : 1);
  }
  return distance / a.length / 50;
}

function trial(detail, x, y, zoom) {
  const values = normalise(polar(detail, { x, y, zoom }));
  // Duplicate the pattern so comparisons can wrap past 360° without copying.
  const pattern = new Float32Array(2 * points);
  pattern.set(values);
  pattern.set(values, points);
  return { x, y, zoom, pattern };
}

// Reversed ink and background can indicate another version of the same logo.
function similarity(correlation) {
  return Math.max(correlation, -correlation - .10);
}

function align(reference, trials, stride = 1) {
  let best = { match: -Infinity };
  for (const { x, y, zoom, pattern } of trials) {
    for (let i = 0; i < sectors; i += stride) {
      const raw = dot(reference, pattern, i * rings);
      const match = stride === 1 ? similarity(raw) : Math.abs(raw);
      if (match > best.match) best = { match, raw, x, y, zoom, angle: angles[i] };
    }
  }
  return best;
}

// Refine the centre, then the angle and zoom, in progressively smaller steps.
function refine(reference, detail, best) {
  function test(pose) {
    const raw = dot(reference, normalise(polar(detail, pose)));
    const match = similarity(raw);
    if (match > best.match) best = { ...pose, match, raw };
  }
  for (const step of [1.5, .75, .375]) {
    const offsets = [-step, 0, step];
    const start = best;
    for (const dx of offsets) for (const dy of offsets) {
      test({ ...start, x: start.x + dx, y: start.y + dy });
    }
    const centred = best;
    for (const da of offsets) for (const dz of offsets) {
      test({ ...centred, angle: centred.angle + da * .04, zoom: centred.zoom + dz * .04 });
    }
  }
  return best.raw;
}

export function rank(image, circle, index) {
  const { detail, colour } = features(image, circle, true);
  const trials = [];
  for (const zoom of [.82, .92, 1, 1.10, 1.20]) {
    for (const x of [-3, 0, 3]) for (const y of [-3, 0, 3]) {
      trials.push(trial(detail, x, y, zoom));
    }
  }

  // Test all nine centres before narrowing the search to likely designs.
  const quick = trials.filter(t => t.zoom === 1);
  const byScore = (a, b) => b.score - a.score;
  const candidates = Object.entries(index).map(([image, text]) => {
    const ref = unpack(text);
    const penalty = colourPenalty(colour, ref.colour);
    const score = align(ref.pattern, quick, 2).match - .65 * penalty;
    return { image, pattern: ref.pattern, penalty, score };
  }).sort(byScore).slice(0, 18);

  for (const cap of candidates) {
    cap.pose = align(cap.pattern, trials);
    cap.score = cap.pose.match - .6 * cap.penalty;
  }
  const finalists = candidates.sort(byScore).slice(0, 8);
  for (const cap of finalists) {
    cap.match = refine(cap.pattern, detail, cap.pose);
    cap.score = similarity(cap.match) - .85 * cap.penalty;
  }
  return finalists.sort(byScore);
}

// A printed circle or a shadow can fool the first pass. Try a finer grid
// when the first result is weak. Manual crops always use rank() directly.
export function searchPhoto(image, index) {
  function search(divisions) {
    const circle = findCircle(image, divisions);
    return { circle, results: rank(image, circle, index) };
  }
  const first = search(24);
  const best = first.results[0];
  if (best.score >= .43 && best.penalty < .26) return first;
  const second = search(32);
  return second.results[0].score > best.score ? second : first;
}
