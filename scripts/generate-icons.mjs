import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const ROOT_DIR = process.cwd();
const SVG_PATH = path.join(ROOT_DIR, 'public', 'icon.svg');
const ICONS_DIR = path.join(ROOT_DIR, 'public', 'icons');
const SCREENSHOTS_DIR = path.join(ROOT_DIR, 'public', 'screenshots');

const ANY_SIZES = [48, 72, 96, 128, 144, 152, 192, 256, 384, 512];
const MASKABLE_SIZES = [192, 512];

async function ensureDir(dir) {
  await fs.promises.mkdir(dir, { recursive: true });
}

async function generateIcons() {
  if (!fs.existsSync(SVG_PATH)) {
    throw new Error(`Missing source SVG at ${SVG_PATH}`);
  }
  await ensureDir(ICONS_DIR);

  const svgBuffer = await fs.promises.readFile(SVG_PATH);

  // 1. Standard "any" PNG icons
  for (const size of ANY_SIZES) {
    const outPath = path.join(ICONS_DIR, `icon-${size}x${size}.png`);
    await sharp(svgBuffer, { density: 512 })
      .resize(size, size)
      .png({ compressionLevel: 9 })
      .toFile(outPath);
  }

  // 2. Maskable PNG icons (full-bleed brand gradient + 15% safe padding on all sides = 70% centered inner artwork)
  for (const size of MASKABLE_SIZES) {
    const innerSize = Math.round(size * 0.7);
    const pad = Math.round((size - innerSize) / 2);

    const bgSvg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
        <defs>
          <linearGradient id="bg" x1="0" y1="0" x2="${size}" y2="${size}" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stop-color="#2563EB" />
            <stop offset="100%" stop-color="#4F46E5" />
          </linearGradient>
        </defs>
        <rect width="${size}" height="${size}" fill="url(#bg)" />
      </svg>`
    );

    const innerPng = await sharp(svgBuffer, { density: 512 })
      .resize(innerSize, innerSize)
      .png()
      .toBuffer();

    const outPath = path.join(ICONS_DIR, `icon-${size}x${size}-maskable.png`);
    await sharp(bgSvg)
      .composite([{ input: innerPng, top: pad, left: pad }])
      .png({ compressionLevel: 9 })
      .toFile(outPath);
  }

  // 3. Apple touch icon (180x180, opaque background recommended by Apple HIG)
  const appleBgSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180" viewBox="0 0 180 180">
      <defs>
        <linearGradient id="appleBg" x1="0" y1="0" x2="180" y2="180" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stop-color="#2563EB" />
          <stop offset="100%" stop-color="#4F46E5" />
        </linearGradient>
      </defs>
      <rect width="180" height="180" fill="url(#appleBg)" />
    </svg>`
  );
  const appleInner = await sharp(svgBuffer, { density: 512 })
    .resize(156, 156)
    .png()
    .toBuffer();
  await sharp(appleBgSvg)
    .composite([{ input: appleInner, top: 12, left: 12 }])
    .png({ compressionLevel: 9 })
    .toFile(path.join(ICONS_DIR, 'apple-touch-icon.png'));

  // 4. Favicons (32x32, 16x16)
  await sharp(svgBuffer, { density: 256 })
    .resize(32, 32)
    .png({ compressionLevel: 9 })
    .toFile(path.join(ICONS_DIR, 'favicon-32x32.png'));

  await sharp(svgBuffer, { density: 256 })
    .resize(16, 16)
    .png({ compressionLevel: 9 })
    .toFile(path.join(ICONS_DIR, 'favicon-16x16.png'));

  // 5. Microsoft Store Logos (300x300 and 50x50)
  await sharp(svgBuffer, { density: 512 })
    .resize(300, 300)
    .png({ compressionLevel: 9 })
    .toFile(path.join(ICONS_DIR, 'store-logo-300x300.png'));

  await sharp(svgBuffer, { density: 256 })
    .resize(50, 50)
    .png({ compressionLevel: 9 })
    .toFile(path.join(ICONS_DIR, 'store-logo-50x50.png'));

  // 6. Shortcut icons (96x96)
  const shortcutSvgs = {
    'shortcut-chats.png': `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96" fill="none">
      <rect width="96" height="96" rx="24" fill="#2563EB"/>
      <path d="M26 32C26 28.6863 28.6863 26 32 26H64C67.3137 26 70 28.6863 70 32V54C70 57.3137 67.3137 60 64 60H44L31 70V60H32C28.6863 60 26 57.3137 26 54V32Z" stroke="#FFFFFF" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="40" cy="43" r="3" fill="#FFFFFF"/><circle cx="48" cy="43" r="3" fill="#FFFFFF"/><circle cx="56" cy="43" r="3" fill="#FFFFFF"/>
    </svg>`,
    'shortcut-calls.png': `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96" fill="none">
      <rect width="96" height="96" rx="24" fill="#059669"/>
      <path d="M36 28H43L47 38L42 41C44.8 46.8 49.2 51.2 55 54L58 49L68 53V60C68 63.3 65.3 66 62 66C44.3 66 30 51.7 30 34C30 30.7 32.7 28 36 28Z" stroke="#FFFFFF" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`,
    'shortcut-family.png': `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96" fill="none">
      <rect width="96" height="96" rx="24" fill="#4F46E5"/>
      <circle cx="40" cy="36" r="7" stroke="#FFFFFF" stroke-width="4.5"/>
      <circle cx="58" cy="38" r="5.5" stroke="#FFFFFF" stroke-width="4.5"/>
      <path d="M26 64C26 55.5 32.3 50 40 50C47.7 50 54 55.5 54 64" stroke="#FFFFFF" stroke-width="4.5" stroke-linecap="round"/>
      <path d="M54 52C61 52 67 56.5 67 64" stroke="#FFFFFF" stroke-width="4.5" stroke-linecap="round"/>
    </svg>`,
  };

  for (const [filename, markup] of Object.entries(shortcutSvgs)) {
    await sharp(Buffer.from(markup))
      .resize(96, 96)
      .png({ compressionLevel: 9 })
      .toFile(path.join(ICONS_DIR, filename));
  }
}

function escapeXml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function buildWideScreenshotSvg(title, subtitle, accentColor, mode) {
  const safeTitle = escapeXml(title);
  const safeSubtitle = escapeXml(subtitle);
  const rightCard =
    mode === 'chats'
      ? `
      <rect x="440" y="96" width="1420" height="888" rx="24" fill="#0A0F1E" stroke="#1E293B" stroke-width="2"/>
      <rect x="440" y="96" width="1420" height="84" rx="24" fill="#0F172A"/>
      <circle cx="508" cy="138" r="24" fill="#2563EB"/>
      <text x="548" y="135" fill="#F8FAFC" font-family="Segoe UI, Arial, sans-serif" font-size="22" font-weight="700">Aarav Sharma</text>
      <text x="548" y="160" fill="#34D399" font-family="Segoe UI, Arial, sans-serif" font-size="14" font-weight="600">Online · Mutual Follow</text>
      <rect x="490" y="230" width="540" height="72" rx="20" fill="#1E293B"/>
      <text x="520" y="274" fill="#E2E8F0" font-family="Segoe UI, Arial, sans-serif" font-size="20">Hey! Ready for our family call tonight?</text>
      <rect x="1120" y="340" width="680" height="76" rx="20" fill="#2563EB"/>
      <text x="1152" y="386" fill="#FFFFFF" font-family="Segoe UI, Arial, sans-serif" font-size="20">Yes! Joined the Family group and tested HD audio.</text>
      <rect x="490" y="456" width="460" height="72" rx="20" fill="#1E293B"/>
      <text x="520" y="500" fill="#E2E8F0" font-family="Segoe UI, Arial, sans-serif" font-size="20">Awesome, see you in HD video soon!</text>
      <rect x="480" y="886" width="1340" height="64" rx="20" fill="#111827" stroke="#334155" stroke-width="1.5"/>
      <text x="515" y="926" fill="#64748B" font-family="Segoe UI, Arial, sans-serif" font-size="19">Type a message...</text>
    `
      : `
      <rect x="440" y="96" width="1420" height="888" rx="24" fill="#0A0F1E" stroke="#1E293B" stroke-width="2"/>
      <rect x="480" y="136" width="660" height="808" rx="24" fill="#111827" stroke="#1E293B" stroke-width="2"/>
      <circle cx="810" cy="440" r="108" fill="#1D4ED8"/>
      <text x="810" y="455" text-anchor="middle" fill="#FFFFFF" font-family="Segoe UI, Arial, sans-serif" font-size="54" font-weight="800">HD</text>
      <text x="810" y="596" text-anchor="middle" fill="#F8FAFC" font-family="Segoe UI, Arial, sans-serif" font-size="28" font-weight="700">1-to-1 Video &amp; Audio Call</text>
      <text x="810" y="636" text-anchor="middle" fill="#94A3B8" font-family="Segoe UI, Arial, sans-serif" font-size="19">Direct peer-to-peer WebRTC encryption</text>
      <rect x="650" y="790" width="90" height="90" rx="45" fill="#1E293B"/>
      <rect x="765" y="790" width="90" height="90" rx="45" fill="#1E293B"/>
      <rect x="880" y="790" width="90" height="90" rx="45" fill="#DC2626"/>
      <rect x="1172" y="136" width="648" height="808" rx="24" fill="#0F172A" stroke="#1E293B" stroke-width="2"/>
      <text x="1212" y="200" fill="#F8FAFC" font-family="Segoe UI, Arial, sans-serif" font-size="28" font-weight="800">Family Groups &amp; Security</text>
      <rect x="1212" y="240" width="568" height="130" rx="18" fill="#1E293B"/>
      <text x="1244" y="294" fill="#FFFFFF" font-family="Segoe UI, Arial, sans-serif" font-size="22" font-weight="700">Sharma Family Group</text>
      <text x="1244" y="332" fill="#94A3B8" font-family="Segoe UI, Arial, sans-serif" font-size="17">Up to 5,000 members · Announcements &amp; Check-ins</text>
      <rect x="1212" y="400" width="568" height="130" rx="18" fill="#1E293B"/>
      <text x="1244" y="454" fill="#FFFFFF" font-family="Segoe UI, Arial, sans-serif" font-size="22" font-weight="700">Passkeys &amp; 2-Step Verification</text>
      <text x="1244" y="492" fill="#94A3B8" font-family="Segoe UI, Arial, sans-serif" font-size="17">Backup codes, active sessions &amp; security alerts</text>
      <rect x="1212" y="560" width="568" height="130" rx="18" fill="#1E293B"/>
      <text x="1244" y="614" fill="#FFFFFF" font-family="Segoe UI, Arial, sans-serif" font-size="22" font-weight="700">Share Profile &amp; QR Code</text>
      <text x="1244" y="652" fill="#94A3B8" font-family="Segoe UI, Arial, sans-serif" font-size="17">Instant connect without sharing private phone numbers</text>
    `;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
    <defs>
      <linearGradient id="screenBg" x1="0" y1="0" x2="1920" y2="1080" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#03050C"/>
        <stop offset="100%" stop-color="#0B1224"/>
      </linearGradient>
    </defs>
    <rect width="1920" height="1080" fill="url(#screenBg)"/>
    <rect x="60" y="96" width="348" height="888" rx="24" fill="#0F172A" stroke="#1E293B" stroke-width="2"/>
    <rect x="92" y="132" width="52" height="52" rx="14" fill="${accentColor}"/>
    <text x="160" y="158" fill="#FFFFFF" font-family="Segoe UI, Arial, sans-serif" font-size="24" font-weight="800">LiveConnect</text>
    <text x="160" y="182" fill="#34D399" font-family="Segoe UI, Arial, sans-serif" font-size="14" font-weight="600">Windows Desktop App</text>
    <rect x="92" y="232" width="284" height="56" rx="14" fill="#2563EB"/>
    <text x="120" y="268" fill="#FFFFFF" font-family="Segoe UI, Arial, sans-serif" font-size="18" font-weight="700">Messages</text>
    <rect x="92" y="308" width="284" height="56" rx="14" fill="#1E293B"/>
    <text x="120" y="344" fill="#CBD5E1" font-family="Segoe UI, Arial, sans-serif" font-size="18" font-weight="600">Search ID &amp; QR</text>
    <rect x="92" y="384" width="284" height="56" rx="14" fill="#1E293B"/>
    <text x="120" y="420" fill="#CBD5E1" font-family="Segoe UI, Arial, sans-serif" font-size="18" font-weight="600">Audio &amp; Video Calls</text>
    <rect x="92" y="460" width="284" height="56" rx="14" fill="#1E293B"/>
    <text x="120" y="496" fill="#CBD5E1" font-family="Segoe UI, Arial, sans-serif" font-size="18" font-weight="600">Family Groups</text>
    <rect x="92" y="536" width="284" height="56" rx="14" fill="#1E293B"/>
    <text x="120" y="572" fill="#CBD5E1" font-family="Segoe UI, Arial, sans-serif" font-size="18" font-weight="600">Profile &amp; Security</text>
    ${rightCard}
    <text x="64" y="58" fill="#F8FAFC" font-family="Segoe UI, Arial, sans-serif" font-size="28" font-weight="800">${safeTitle}</text>
    <text x="1856" y="58" text-anchor="end" fill="#94A3B8" font-family="Segoe UI, Arial, sans-serif" font-size="18">${safeSubtitle}</text>
  </svg>`;
}

function buildNarrowScreenshotSvg(title, subtitle, accentColor, bullets) {
  const safeTitle = escapeXml(title);
  const safeSubtitle = escapeXml(subtitle);
  const rows = bullets
    .map(
      (b, idx) => `
      <rect x="84" y="${470 + idx * 210}" width="912" height="172" rx="28" fill="#0F172A" stroke="#1E293B" stroke-width="2"/>
      <circle cx="152" cy="${556 + idx * 210}" r="30" fill="${accentColor}" opacity="0.22"/>
      <circle cx="152" cy="${556 + idx * 210}" r="14" fill="${accentColor}"/>
      <text x="208" y="${546 + idx * 210}" fill="#F8FAFC" font-family="Segoe UI, Arial, sans-serif" font-size="30" font-weight="700">${escapeXml(b.heading)}</text>
      <text x="208" y="${590 + idx * 210}" fill="#94A3B8" font-family="Segoe UI, Arial, sans-serif" font-size="22">${escapeXml(b.detail)}</text>
    `
    )
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920">
    <defs>
      <linearGradient id="mobBg" x1="0" y1="0" x2="1080" y2="1920" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stop-color="#03050C"/>
        <stop offset="100%" stop-color="#0B1224"/>
      </linearGradient>
    </defs>
    <rect width="1080" height="1920" fill="url(#mobBg)"/>
    <rect x="60" y="90" width="960" height="160" rx="32" fill="#0F172A" stroke="#1E293B" stroke-width="2"/>
    <rect x="96" y="132" width="76" height="76" rx="20" fill="${accentColor}"/>
    <text x="196" y="166" fill="#FFFFFF" font-family="Segoe UI, Arial, sans-serif" font-size="34" font-weight="800">LiveConnect</text>
    <text x="196" y="202" fill="#94A3B8" font-family="Segoe UI, Arial, sans-serif" font-size="22">${safeSubtitle}</text>
    <text x="84" y="352" fill="#FFFFFF" font-family="Segoe UI, Arial, sans-serif" font-size="48" font-weight="800">${safeTitle}</text>
    <text x="84" y="404" fill="#94A3B8" font-family="Segoe UI, Arial, sans-serif" font-size="24">Branded preview — replace with live screenshot</text>
    ${rows}
    <rect x="60" y="1690" width="960" height="140" rx="32" fill="#0F172A" stroke="#1E293B" stroke-width="2"/>
    <text x="190" y="1770" text-anchor="middle" fill="#60A5FA" font-family="Segoe UI, Arial, sans-serif" font-size="24" font-weight="700">Chats</text>
    <text x="415" y="1770" text-anchor="middle" fill="#94A3B8" font-family="Segoe UI, Arial, sans-serif" font-size="24" font-weight="600">Search</text>
    <text x="645" y="1770" text-anchor="middle" fill="#94A3B8" font-family="Segoe UI, Arial, sans-serif" font-size="24" font-weight="600">Calls</text>
    <text x="870" y="1770" text-anchor="middle" fill="#94A3B8" font-family="Segoe UI, Arial, sans-serif" font-size="24" font-weight="600">Family</text>
  </svg>`;
}

async function generateScreenshots() {
  await ensureDir(SCREENSHOTS_DIR);

  const wideSpecs = [
    {
      filename: 'desktop-chats-1920x1080.png',
      svg: buildWideScreenshotSvg(
        'LiveConnect — Real-Time Messaging',
        '1920×1080 Desktop Preview (replace with real app capture)',
        '#2563EB',
        'chats'
      ),
    },
    {
      filename: 'desktop-calls-family-1920x1080.png',
      svg: buildWideScreenshotSvg(
        'LiveConnect — HD Calls, Family Groups & Security',
        '1920×1080 Desktop Preview (replace with real app capture)',
        '#4F46E5',
        'calls'
      ),
    },
  ];

  for (const spec of wideSpecs) {
    await sharp(Buffer.from(spec.svg))
      .resize(1920, 1080)
      .png({ compressionLevel: 9 })
      .toFile(path.join(SCREENSHOTS_DIR, spec.filename));
  }

  const narrowSpecs = [
    {
      filename: 'mobile-chats-1080x1920.png',
      svg: buildNarrowScreenshotSvg('Real-Time Chat & Official Updates', '1-to-1 Messaging & Media', '#2563EB', [
        { heading: 'Instant Messaging', detail: 'Typing indicators, read receipts, replies & reactions' },
        { heading: 'Custom Chat Bubbles & Themes', detail: 'Personalize conversations with rich styles' },
        { heading: 'Disappearing Messages', detail: 'Timed message cleanup for added privacy' },
        { heading: 'Official LiveConnect Chat', detail: 'Verified updates and safety notices' },
        { heading: 'Private Account Controls', detail: 'Mutual follow protection before direct messages' },
      ]),
    },
    {
      filename: 'mobile-calls-1080x1920.png',
      svg: buildNarrowScreenshotSvg('HD Audio & Video Calling', 'Peer-to-Peer WebRTC Calls', '#059669', [
        { heading: 'Crystal-Clear Voice Calls', detail: 'Direct peer-to-peer WebRTC audio streams' },
        { heading: '1-to-1 Video Calling', detail: 'Front & rear camera switching and mute controls' },
        { heading: 'Live Call History', detail: 'Missed, outgoing, and incoming call records' },
        { heading: 'Device Test in Settings', detail: 'Test microphone & camera before calling' },
        { heading: 'Zero Call Recording', detail: 'Calls stream live and are never stored on servers' },
      ]),
    },
    {
      filename: 'mobile-family-1080x1920.png',
      svg: buildNarrowScreenshotSvg('Family Groups & QR Connect', 'Connect Safely with Everyone', '#4F46E5', [
        { heading: 'Family Groups (Up to 5,000)', detail: 'Invite links, announcements & relation tags' },
        { heading: 'Share Profile & Scan QR', detail: 'Connect fast with user ID links and QR codes' },
        { heading: 'Add Friends & City Match', detail: 'Optional location discovery & contact match' },
        { heading: 'Blue Verified Badges', detail: 'Request profile verification directly in app' },
        { heading: 'Passkeys & 2-Step Verification', detail: 'Backup codes, session list & security alerts' },
      ]),
    },
  ];

  for (const spec of narrowSpecs) {
    await sharp(Buffer.from(spec.svg))
      .resize(1080, 1920)
      .png({ compressionLevel: 9 })
      .toFile(path.join(SCREENSHOTS_DIR, spec.filename));
  }
}

async function main() {
  await generateIcons();
  await generateScreenshots();
  console.log('Generated PWA icons in public/icons/ and placeholder screenshots in public/screenshots/.');
}

main().catch((err) => {
  console.error('Icon/screenshot generation failed:', err);
  process.exit(1);
});
