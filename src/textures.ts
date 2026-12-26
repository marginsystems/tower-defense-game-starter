import * as THREE from 'three';

function createCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D canvas context');
  }
  return [canvas, ctx];
}

function seededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function createSkyBackdropTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(32, 512);
  const grad = ctx.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0.0, '#6fa4cc');
  grad.addColorStop(0.38, '#b9d6e8');
  grad.addColorStop(0.64, '#efe4d2');
  grad.addColorStop(0.84, '#d8d3c8');
  grad.addColorStop(1.0, '#9eb0be');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 32, 512);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createSandstoneTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(512, 512);
  const rand = seededRandom(4207);

  ctx.fillStyle = '#d8c4a0';
  ctx.fillRect(0, 0, 512, 512);

  const grad = ctx.createLinearGradient(0, 0, 512, 512);
  grad.addColorStop(0, 'rgba(255, 248, 232, 0.22)');
  grad.addColorStop(0.5, 'rgba(205, 179, 138, 0.08)');
  grad.addColorStop(1, 'rgba(150, 126, 94, 0.22)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  for (let i = 0; i < 3600; i += 1) {
    const x = rand() * 512;
    const y = rand() * 512;
    const r = 0.6 + rand() * 2.2;
    ctx.fillStyle =
      rand() > 0.48
        ? `rgba(255, 249, 236, ${0.06 + rand() * 0.12})`
        : `rgba(128, 102, 72, ${0.05 + rand() * 0.11})`;
    ctx.fillRect(x, y, r, r);
  }

  ctx.strokeStyle = 'rgba(116, 96, 70, 0.24)';
  ctx.lineWidth = 2;
  const step = 128;
  for (let p = 0; p <= 512; p += step) {
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, 512);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(512, p);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 2);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createBuildPadTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(256, 256);
  const rand = seededRandom(9911);

  ctx.fillStyle = '#e7dac2';
  ctx.fillRect(0, 0, 256, 256);

  const grad = ctx.createLinearGradient(0, 0, 256, 256);
  grad.addColorStop(0, 'rgba(255, 252, 244, 0.45)');
  grad.addColorStop(1, 'rgba(176, 152, 118, 0.35)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  for (let i = 0; i < 900; i += 1) {
    const x = rand() * 256;
    const y = rand() * 256;
    const s = 1 + rand() * 2;
    ctx.fillStyle =
      rand() > 0.5 ? 'rgba(255,255,255,0.12)' : 'rgba(130, 108, 82, 0.09)';
    ctx.fillRect(x, y, s, s);
  }

  // Outer bevel frame
  ctx.strokeStyle = 'rgba(92, 78, 60, 0.42)';
  ctx.lineWidth = 10;
  ctx.strokeRect(5, 5, 246, 246);

  // Subtle inner inset square
  ctx.strokeStyle = 'rgba(255, 250, 240, 0.65)';
  ctx.lineWidth = 3;
  ctx.strokeRect(16, 16, 224, 224);

  // Corner tactical L-brackets
  ctx.strokeStyle = '#5f738a';
  ctx.lineWidth = 6;
  const inset = 34;
  const arm = 34;
  const corners = [
    [inset, inset, 1, 1],
    [256 - inset, inset, -1, 1],
    [inset, 256 - inset, 1, -1],
    [256 - inset, 256 - inset, -1, -1],
  ];
  for (const [cx, cy, dx, dy] of corners) {
    ctx.beginPath();
    ctx.moveTo(cx + dx * arm, cy);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + dy * arm);
    ctx.stroke();
  }

  // Subtle center socket ring
  ctx.strokeStyle = 'rgba(95, 115, 138, 0.34)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(128, 128, 34, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = 'rgba(95, 115, 138, 0.32)';
  ctx.beginPath();
  ctx.arc(128, 128, 7, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createPathTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(256, 256);
  const rand = seededRandom(31337);

  ctx.fillStyle = '#394658';
  ctx.fillRect(0, 0, 256, 256);

  const rows = 4;
  const cols = 4;
  const tileW = 256 / cols;
  const tileH = 256 / rows;

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const shade = 52 + Math.floor(rand() * 18);
      const blue = shade + 18;
      const green = shade + 9;
      ctx.fillStyle = `rgb(${shade}, ${green}, ${blue})`;
      const offsetX = r % 2 === 1 ? tileW * 0.5 : 0;
      const x = (c * tileW + offsetX) % 256;
      const y = r * tileH;
      ctx.fillRect(x + 3, y + 3, tileW - 6, tileH - 6);
      if (x + tileW > 256) {
        ctx.fillRect(x - 256 + 3, y + 3, tileW - 6, tileH - 6);
      }
    }
  }

  for (let i = 0; i < 800; i += 1) {
    const x = rand() * 256;
    const y = rand() * 256;
    ctx.fillStyle = rand() > 0.5 ? 'rgba(203, 213, 225, 0.08)' : 'rgba(15, 23, 42, 0.16)';
    ctx.fillRect(x, y, 2, 2);
  }

  // Recessed edge vignette
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.45)';
  ctx.lineWidth = 10;
  ctx.strokeRect(4, 4, 248, 248);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createChevronTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(128, 128);
  ctx.clearRect(0, 0, 128, 128);

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Soft outer glow
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.35)';
  ctx.lineWidth = 18;
  ctx.beginPath();
  ctx.moveTo(30, 82);
  ctx.lineTo(64, 42);
  ctx.lineTo(98, 82);
  ctx.stroke();

  // Crisp bright core chevron
  ctx.strokeStyle = '#7dd3fc';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.moveTo(30, 82);
  ctx.lineTo(64, 42);
  ctx.lineTo(98, 82);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createRingTexture(colorHex: string): THREE.CanvasTexture {
  const [canvas, ctx] = createCanvas(256, 256);
  ctx.clearRect(0, 0, 256, 256);

  const grad = ctx.createRadialGradient(128, 128, 92, 128, 128, 124);
  grad.addColorStop(0.0, 'rgba(255,255,255,0)');
  grad.addColorStop(0.55, 'rgba(255,255,255,0.22)');
  grad.addColorStop(0.84, 'rgba(255,255,255,0.92)');
  grad.addColorStop(1.0, 'rgba(255,255,255,0)');

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(128, 128, 124, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalCompositeOperation = 'source-in';
  ctx.fillStyle = colorHex;
  ctx.fillRect(0, 0, 256, 256);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
